#!/usr/bin/env bash
# ============================================================
# Workstud LMS — установка DEV/DEMO-версии на Debian 13
#   - установка в /opt/lms от выделенного пользователя lms
#   - получение ПО по SSH (ветка REPO_BRANCH)
#   - SSH-ключ для lms генерируется автоматически, если его нет
#   - NODE_ENV=development, DEMO_MODE=true, TRUST_PROXY=true (nginx перед приложением)
#   - SESSION_SECRET не требуется: в dev у приложения есть встроенный фолбэк
#   - БД пересоздаётся КАЖДЫЙ ЧАС (systemd timer lms-reset-db.timer):
#     схема и демо-данные генерируются заново при старте приложения
#
# Скрипт идемпотентен: повторный запуск не ломает установку.
# Запускать под пользователем с правами sudo: bash install-lms-dev.sh
# ============================================================

set -euo pipefail

APP_DIR="/opt/lms"
SERVICE_NAME="lms"
REPO_URL_SSH="git@gitverse.ru:InternetSecurityAccess/lms.git"
REPO_BRANCH="master"             # при необходимости замените (точное имя ветки!)
LMS_HOME="/var/lib/lms"
SSH_DIR="${LMS_HOME}/.ssh"
SSH_KEY="${SSH_DIR}/id_ed25519"
SSH_PUB="${SSH_KEY}.pub"
SSH_KNOWN_HOSTS="${SSH_DIR}/known_hosts"

DB_NAME="workstud"
DB_USER="workstud"

# ============================================
# 1. Подготовка системы
# ============================================
echo "==> Обновление пакетов..."
sudo apt update

echo "==> Установка базовых утилит..."
sudo apt install -y curl git wget ca-certificates gnupg apt-transport-https openssh-client unzip

# ============================================
# 2. PostgreSQL
# ============================================
echo "==> Установка PostgreSQL..."
if ! command -v psql >/dev/null 2>&1; then
  sudo apt install -y postgresql postgresql-contrib
fi
sudo systemctl enable postgresql
sudo systemctl start postgresql

# --- Пароль БД ---
# Логика:
#   1) если .env уже существует — берём пароль из него;
#   2) иначе, если пользователь БД уже существует — прежний пароль (старые установки);
#   3) иначе генерируем новый случайный пароль.
DB_PASSWORD=""
if [ -f "${APP_DIR}/.env" ]; then
  DB_PASSWORD=$(grep -E '^PGPASSWORD=' "${APP_DIR}/.env" | head -n1 | cut -d= -f2- || true)
fi

if sudo -u postgres psql -tAc "SELECT 1 FROM pg_roles WHERE rolname='${DB_USER}'" | grep -q 1; then
  echo "==> Пользователь БД ${DB_USER} уже существует"
  if [ -z "${DB_PASSWORD}" ]; then
    DB_PASSWORD="51b123815d6ced2fb26508f585c03a11"
    sudo -u postgres psql -c "ALTER USER ${DB_USER} WITH PASSWORD '${DB_PASSWORD}';"
  fi
else
  echo "==> Генерация пароля БД..."
  DB_PASSWORD=$(node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))" 2>/dev/null \
    || openssl rand -base64 24 | tr '+/' '-_' | tr -d '=')
  sudo -u postgres psql -c "CREATE USER ${DB_USER} WITH PASSWORD '${DB_PASSWORD}';"
fi

# --- База данных ---
if ! sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='${DB_NAME}'" | grep -q 1; then
  sudo -u postgres psql -c "CREATE DATABASE ${DB_NAME};"
else
  echo "==> БД ${DB_NAME} уже существует"
fi
sudo -u postgres psql -c "ALTER DATABASE ${DB_NAME} OWNER TO ${DB_USER};"
sudo -u postgres psql -c "GRANT ALL PRIVILEGES ON DATABASE ${DB_NAME} TO ${DB_USER};"

# ============================================
# 3. Node.js 22+
# ============================================
if ! command -v node >/dev/null 2>&1 || [ "$(node -v | sed 's/^v//' | cut -d. -f1)" -lt 22 ]; then
  echo "==> Установка Node.js 22..."
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt install -y nodejs
fi

NODE_MAJOR=$(node -v | sed 's/^v//' | cut -d. -f1)
if [ "${NODE_MAJOR}" -lt 22 ]; then
  echo "ОШИБКА: требуется Node.js >= 22, установлено $(node -v)" >&2
  exit 1
fi
echo "Node: $(node -v)"
echo "npm:  $(npm -v)"

# ============================================
# 4. Выделенный пользователь lms
# ============================================
if ! id -u lms >/dev/null 2>&1; then
  sudo useradd --system --create-home --home-dir "${LMS_HOME}" --shell /usr/sbin/nologin lms
fi
sudo usermod -aG systemd-journal lms
sudo mkdir -p "${APP_DIR}"
sudo chown lms:lms "${APP_DIR}"

# ============================================
# 5. SSH-ключ для lms и клонирование репозитория по SSH
# ============================================
# Ключ генерируется от имени пользователя lms — именно он делает git pull
# из админки. Если ключ уже есть (id_ed25519 или id_rsa), используется
# существующий; существующий ключ не перезаписывается.
if [ ! -f "${SSH_KEY}" ] && [ ! -f "${SSH_DIR}/id_rsa" ]; then
  echo "==> Генерация SSH-ключа для lms..."
  sudo -H -u lms mkdir -p "${SSH_DIR}"
  sudo -H -u lms chmod 700 "${SSH_DIR}"
  sudo -H -u lms ssh-keygen -t ed25519 -C "lms-deploy" -f "${SSH_KEY}" -N ""
else
  echo "==> SSH-ключ уже существует, использую его"
fi

echo "==> Добавление gitverse.ru в known_hosts..."
if [ ! -f "${SSH_KNOWN_HOSTS}" ]; then
  sudo -H -u lms touch "${SSH_KNOWN_HOSTS}"
fi
sudo -H -u lms bash -c "ssh-keyscan gitverse.ru >> ${SSH_KNOWN_HOSTS} 2>/dev/null || true"
sudo chown lms:lms "${SSH_KNOWN_HOSTS}"
sudo chmod 600 "${SSH_KNOWN_HOSTS}"

# SSH ищет ключи в $HOME/.ssh. Дом lms — /var/lib/lms, а не /home/lms,
# поэтому создаём symlink, чтобы SSH гарантированно нашёл ключи.
if [ ! -e /home/lms ]; then
  sudo ln -s "${LMS_HOME}" /home/lms
  sudo chown -h lms:lms /home/lms
fi

# --- Проверка доступа и ветки ---
echo "==> Проверка доступа к репозиторию и ветки ${REPO_BRANCH}..."
if ! sudo -H -u lms git ls-remote --exit-code "${REPO_URL_SSH}" "refs/heads/${REPO_BRANCH}" >/dev/null 2>&1; then
  echo "ОШИБКА: ветка ${REPO_BRANCH} недоступна (нет доступа или ветка не существует)." >&2
  echo "" >&2
  echo "1) Если ключ только что сгенерирован, добавьте публичный ключ в gitverse.ru" >&2
  echo "   как Deploy key с правом чтения:" >&2
  echo "   sudo cat ${SSH_PUB}" >&2
  echo "2) Проверьте точное имя ветки:" >&2
  echo "   sudo -H -u lms git ls-remote --heads ${REPO_URL_SSH}" >&2
  echo "" >&2
  echo "После этого запустите скрипт повторно — установка продолжится с этого места." >&2
  exit 1
fi
echo "    Ветка ${REPO_BRANCH} доступна."

# ============================================
# 5.5. Очистка каталога (dev — всегда чистая установка)
# ============================================
echo "==> Очистка каталога ${APP_DIR}..."
sudo systemctl stop "${SERVICE_NAME}" 2>/dev/null || true
sudo rm -rf "${APP_DIR}"
sudo mkdir -p "${APP_DIR}"
sudo chown lms:lms "${APP_DIR}"

# ============================================
# 5. Клонирование репозитория
# ============================================
echo "==> Клонирование репозитория по SSH (ветка ${REPO_BRANCH})..."
sudo -H -u lms git clone -b "${REPO_BRANCH}" "${REPO_URL_SSH}" "${APP_DIR}"
sudo chown -R lms:lms "${APP_DIR}"

# ============================================
# 6. Настройка окружения (.env) — DEV/DEMO
# ============================================
# В dev-режиме .env создаётся СВЕЖИЙ каждый раз — это гарантирует
# что все значения (включая PGPASSWORD) установлены корректно.
echo "==> Создание .env (dev/demo)..."
ADMIN_PASSWORD=$(node -e "console.log(require('crypto').randomBytes(16).toString('base64url'))" 2>/dev/null \
  || openssl rand -base64 16 | tr '+/' '-_' | tr -d '=')

sudo tee "${APP_DIR}/.env" > /dev/null <<EOF
NODE_ENV=development
PORT=3000
HOST=0.0.0.0

PGHOST=localhost
PGPORT=5432
PGDATABASE=${DB_NAME}
PGUSER=${DB_USER}
PGPASSWORD=${DB_PASSWORD}

DATA_DIR=${APP_DIR}/data
STORAGE_DIR=${APP_DIR}/data/storage

ADMIN_NAME=admin
ADMIN_DISPLAY_NAME=Администратор
ADMIN_PASSWORD=${ADMIN_PASSWORD}

# В dev SESSION_SECRET не обязателен — у приложения есть встроенный фолбэк.
#SESSION_SECRET=

# Nginx стоит перед приложением — доверяем его заголовкам
TRUST_PROXY=true

# Демо-режим: вход кнопками без пароля, демо-данные создаются автоматически
DEMO_MODE=true
EOF
ADMIN_PASSWORD_OUT="${ADMIN_PASSWORD}"
DB_PASSWORD_OUT="${DB_PASSWORD}"
sudo chown lms:lms "${APP_DIR}/.env"
sudo chmod 600 "${APP_DIR}/.env"

echo "==> Каталоги данных..."
sudo -H -u lms mkdir -p "${APP_DIR}/data/storage" "${APP_DIR}/data/chat" "${APP_DIR}/data/support"

# ============================================
# 6.5. Очистка БД (dev/demo — пересоздаём каждый раз)
# ============================================
echo "==> Очистка БД (dev/demo режим)..."
sudo -u postgres psql -c "DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE);"
sudo -u postgres psql -c "CREATE DATABASE ${DB_NAME} OWNER ${DB_USER};"
sudo -u postgres psql -d "${DB_NAME}" -c "CREATE EXTENSION IF NOT EXISTS pg_trgm;"
echo "    БД пересоздана"

# ============================================
# 7. Зависимости (в dev — полные, включая devDependencies)
# ============================================
echo "==> Установка зависимостей LMS (npm install)..."
sudo -H -u lms bash -c "cd ${APP_DIR} && npm install"

# ============================================
# 7.1. Установка lms-manager
# ============================================
echo "==> Установка lms-manager..."
if [ -d "${APP_DIR}/lms-manager" ]; then
  sudo -H -u lms bash -c "cd ${APP_DIR}/lms-manager && npm install --omit=dev"
  echo "    lms-manager установлен"
else
  echo "    lms-manager не найден — пропускаю"
fi

# ============================================
# 8. systemd-сервисы (DEV — пересоздаём всегда)
# ============================================
# В dev-режиме сервисы пересоздаются каждый раз для чистой установки.
echo "==> Установка systemd-сервисов..."

# LMS сервис
sudo tee /etc/systemd/system/lms.service > /dev/null <<EOF
[Unit]
Description=Workstud LMS
After=network.target postgresql.service

[Service]
Type=simple
User=lms
WorkingDirectory=${APP_DIR}
ExecStart=/usr/bin/node --env-file=${APP_DIR}/.env server.js
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF

# lms-manager сервис
MANAGER_PASSWORD=$(node -e "console.log(require('crypto').randomBytes(16).toString('base64url'))" 2>/dev/null \
  || openssl rand -base64 16 | tr '+/' '-_' | tr -d '=')
sudo tee /etc/systemd/system/lms-manager.service > /dev/null <<EOF
[Unit]
Description=LMS Server Manager — независимый сервер управления LMS
After=network.target postgresql.service

[Service]
Type=simple
User=root
WorkingDirectory=${APP_DIR}/lms-manager
ExecStart=/usr/bin/node index.js
Restart=always
RestartSec=3
StandardOutput=journal
StandardError=journal
Environment=NODE_ENV=production
Environment=SERVER_MANAGER_PASSWORD=${MANAGER_PASSWORD}
Environment=LMS_URL=http://localhost:3000

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable "${SERVICE_NAME}" lms-manager
sudo systemctl restart "${SERVICE_NAME}" lms-manager
echo "    Сервисы установлены и запущены"
echo "    Пароль менеджера: ${MANAGER_PASSWORD}"

# ============================================
# 9. Sudoers для админки
# ============================================
echo "==> Настройка sudoers..."
sudo tee /etc/sudoers.d/lms > /dev/null <<'EOF'
Defaults:lms !requiretty
lms ALL=(root) NOPASSWD: /usr/bin/systemctl restart lms, /usr/bin/systemctl reload lms, /usr/bin/systemctl status lms --no-pager, /usr/bin/journalctl --rotate --flush
# lms-manager (root) может выполнять команды от имени lms и postgres
root ALL=(lms) NOPASSWD: /usr/bin/git, /usr/bin/npm, /usr/bin/node
root ALL=(postgres) NOPASSWD: /usr/bin/pg_dump, /usr/bin/psql
EOF
sudo chmod 440 /etc/sudoers.d/lms
sudo visudo -c

# ============================================
# 10. Проверка запуска
# ============================================
echo "==> Ожидание запуска приложения..."
APP_UP=false
for i in $(seq 1 15); do
  if curl -fsS -o /dev/null http://localhost:3000; then
    APP_UP=true
    break
  fi
  sleep 2
done

if [ "${APP_UP}" = "true" ]; then
  echo "==> Приложение отвечает на http://localhost:3000"
else
  echo "ВНИМАНИЕ: приложение не ответило за 30 секунд."
  echo "Диагностика: sudo journalctl -u ${SERVICE_NAME} -n 30 --no-pager"
fi

# ============================================
# 11. Ожидание схемы БД и индексы
# ============================================
echo "==> Ожидание создания схемы БД приложением..."
SCHEMA_UP=false
for i in $(seq 1 36); do
  TABLES=$(sudo -u postgres psql -d "${DB_NAME}" -tAc "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'" 2>/dev/null || echo 0)
  if [ "${TABLES}" -gt 0 ] 2>/dev/null; then
    SCHEMA_UP=true
    break
  fi
  sleep 5
done

if [ "${SCHEMA_UP}" = "true" ]; then
  echo "==> Схема БД создана — применяю индексы..."
  sudo -u postgres psql -d "${DB_NAME}" -c "CREATE EXTENSION IF NOT EXISTS pg_trgm;" || true
  sudo -u postgres psql -d "${DB_NAME}" <<'SQL' || true
CREATE INDEX IF NOT EXISTS idx_groups_name_trgm ON groups USING GIN (name gin_trgm_ops) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_topics_assignment ON topics(assignment_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_topics_quiz ON topics(quiz_id) WHERE deleted_at IS NULL;
SQL
else
  echo "ВНИМАНИЕ: схема БД так и не создалась за 3 минуты."
  echo "Запустите скрипт повторно позже — индексы применятся сами."
fi

# ============================================
# 12. Ежечасный сброс БД и данных (dev/demo)
# ============================================
# Если понаколупали данными — каждый час всё очищается автоматически.
echo "==> Настройка ежечасного сброса (lms-reset-db.timer)..."
sudo tee /usr/local/bin/lms-reset-db.sh > /dev/null <<EOF
#!/usr/bin/env bash
set -u
LOG_TAG="lms-reset-db"
log() { echo "[\$(date '+%Y-%m-%d %H:%M:%S')] [\${LOG_TAG}] \$*"; }

log "Сброс БД ${DB_NAME}..."
sudo -u postgres psql -c "DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE);" >>/var/log/lms-reset-db.log 2>&1
sudo -u postgres psql -c "CREATE DATABASE ${DB_NAME} OWNER ${DB_USER};" >>/var/log/lms-reset-db.log 2>&1
sudo -u postgres psql -d "${DB_NAME}" -c "CREATE EXTENSION IF NOT EXISTS pg_trgm;" >>/var/log/lms-reset-db.log 2>&1

sudo systemctl restart lms
log "Сервис перезапущен, ожидаю воссоздания схемы..."

for i in \$(seq 1 36); do
  TABLES=\$(sudo -u postgres psql -d "${DB_NAME}" -tAc "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'" 2>/dev/null || echo 0)
  if [ "\${TABLES}" -gt 0 ] 2>/dev/null; then
    sudo -u postgres psql -d "${DB_NAME}" <<'SQL' >>/var/log/lms-reset-db.log 2>&1
CREATE INDEX IF NOT EXISTS idx_groups_name_trgm ON groups USING GIN (name gin_trgm_ops) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_topics_assignment ON topics(assignment_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_topics_quiz ON topics(quiz_id) WHERE deleted_at IS NULL;
SQL
    log "Схема восстановлена, индексы применены."
    exit 0
  fi
  sleep 5
done
log "ОШИБКА: схема не создалась за 3 минуты."
exit 1
EOF
sudo chmod 755 /usr/local/bin/lms-reset-db.sh
sudo touch /var/log/lms-reset-db.log
sudo chown root:root /var/log/lms-reset-db.log
sudo chmod 640 /var/log/lms-reset-db.log

# sudoers: разрешаем lms выполнять скрипт сброса
sudo tee /etc/sudoers.d/lms > /dev/null <<'EOF'
Defaults:lms !requiretty
lms ALL=(root) NOPASSWD: /usr/bin/systemctl restart lms, /usr/bin/systemctl reload lms, /usr/bin/systemctl status lms --no-pager, /usr/bin/journalctl --rotate --flush, /usr/local/bin/lms-reset-db.sh
EOF
sudo chmod 440 /etc/sudoers.d/lms
sudo visudo -c

sudo tee /etc/systemd/system/lms-reset-db.service > /dev/null <<'EOF'
[Unit]
Description=Workstud LMS — hourly DB reset (dev/demo)
After=network.target postgresql.service lms.service

[Service]
Type=oneshot
ExecStart=/usr/local/bin/lms-reset-db.sh
EOF

sudo tee /etc/systemd/system/lms-reset-db.timer > /dev/null <<'EOF'
[Unit]
Description=Run lms-reset-db hourly

[Timer]
OnCalendar=hourly
Persistent=false

[Install]
WantedBy=timers.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable --now lms-reset-db.timer
echo "    Ежечасный сброс активен (полный сброс БД + схемы)"

# ============================================
# 13. Итог
# ============================================
echo ""
echo "============================================"
echo "Установка DEV/DEMO завершена!"
echo "Приложение: http://localhost:3000"
echo "Менеджер сервера: http://localhost:8080 (пароль: ${MANAGER_PASSWORD})"
echo "Каталог установки: ${APP_DIR}"
echo "Репозиторий: ${REPO_URL_SSH} (ветка ${REPO_BRANCH})"
echo ""
echo "Пароль администратора (сохраните!): ${ADMIN_PASSWORD_OUT}"
echo "Пароль БД: ${DB_PASSWORD_OUT}"
echo "SSH-ключ для деплоя: ${SSH_KEY} (публичный: ${SSH_PUB})"
echo ""
echo "Полезные команды:"
echo "  sudo systemctl status lms              # статус LMS"
echo "  sudo systemctl status lms-manager      # статус менеджера"
echo "  sudo systemctl restart lms             # перезапуск LMS"
echo "  sudo journalctl -u lms -f              # логи LMS в реальном времени"
echo "  sudo systemctl start lms-reset-db      # сбросить БД прямо сейчас"
echo "  sudo systemctl disable lms-reset-db.timer  # выключить ежечасный сброс"
echo ""
echo "Важно: ежечасный сброс очищает БД и схему автоматически."
echo "Чтобы отключить: sudo systemctl disable --now lms-reset-db.timer"
echo ""
echo "Обновление вручную (от пользователя lms):"
echo "  cd ${APP_DIR} && sudo -H -u lms git pull origin ${REPO_BRANCH}"
echo "  sudo -H -u lms bash -c 'cd ${APP_DIR} && npm install'"
echo "  sudo systemctl restart ${SERVICE_NAME}"
echo "  sudo systemctl restart lms-manager"
echo "============================================"
