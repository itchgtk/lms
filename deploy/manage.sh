#!/bin/sh
# ============================================================
# Workstud LMS — управление сервером (POSIX sh)
#   - обновление кода
#   - перезапуск сервиса
#   - просмотр логов
#   - проверка статуса
# ============================================================

APP_DIR="/opt/lms"
SERVICE_NAME="lms"
MANAGER_SERVICE="lms-manager"
DB_NAME="workstud"
BACKUP_DIR="/var/backups/lms"
REPO_URL_SSH="git@gitverse.ru:InternetSecurityAccess/lms.git"

# Цвета (если терминал поддерживает)
RED=""
GREEN=""
YELLOW=""
BLUE=""
CYAN=""
NC=""
if [ -t 1 ]; then
    RED="\033[0;31m"
    GREEN="\033[0;32m"
    YELLOW="\033[1;33m"
    BLUE="\033[0;34m"
    CYAN="\033[0;36m"
    NC="\033[0m"
fi

info()    { printf "${BLUE}[INFO]${NC} %s\n" "$1"; }
success() { printf "${GREEN}[OK]${NC} %s\n" "$1"; }
warn()    { printf "${YELLOW}[WARN]${NC} %s\n" "$1"; }
error()   { printf "${RED}[ERROR]${NC} %s\n" "$1" >&2; }

# ============================================
# 1. Обновление кода
# ============================================
cmd_update() {
    printf "\nВетка [master]: "
    read branch
    branch="${branch:-master}"

    info "Обновление до ветки $branch..."

    # Добавляем репозиторий в safe.directory
    sudo git config --global --add safe.directory /opt/lms 2>/dev/null || true
    sudo -H -u lms git config --global --add safe.directory /opt/lms 2>/dev/null || true

    # Проверка подключения к репозиторию
    if ! sudo -H -u lms git ls-remote --exit-code "${REPO_URL_SSH}" >/dev/null 2>&1; then
        error "Нет подключения к репозиторию!"
        return 1
    fi

    # Остановка сервиса
    info "Остановка сервиса..."
    sudo systemctl stop "${SERVICE_NAME}" || true

    # Бэкап текущей версии
    backup_name="backup-$(date +%Y%m%d-%H%M%S)"
    info "Создание бэкапа: $backup_name..."
    sudo mkdir -p "${BACKUP_DIR}"
    sudo cp -r "${APP_DIR}" "${BACKUP_DIR}/${backup_name}" 2>/dev/null || \
        sudo cp -r "${APP_DIR}" "/tmp/${backup_name}"

    # Сброс локальных изменений перед обновлением
    info "Сброс локальных изменений..."
    sudo -H -u lms git -C "${APP_DIR}" reset --hard HEAD 2>&1 || true
    sudo -H -u lms git -C "${APP_DIR}" clean -fd 2>&1 || true

    # Обновление кода от пользователя lms
    info "Обновление кода..."
    if ! sudo -H -u lms git -C "${APP_DIR}" fetch origin "${branch}" 2>&1; then
        error "Не удалось обновить код!"
        info "Восстановление из бэкапа..."
        sudo rm -rf "${APP_DIR}"
        sudo cp -r "${BACKUP_DIR}/${backup_name}" "${APP_DIR}" 2>/dev/null || \
            sudo cp -r "/tmp/${backup_name}" "${APP_DIR}"
        sudo systemctl start "${SERVICE_NAME}"
        return 1
    fi

    if ! sudo -H -u lms git -C "${APP_DIR}" checkout -B "${branch}" "origin/${branch}" 2>&1; then
        error "Не удалось переключить ветку!"
        info "Восстановление из бэкапа..."
        sudo rm -rf "${APP_DIR}"
        sudo cp -r "${BACKUP_DIR}/${backup_name}" "${APP_DIR}" 2>/dev/null || \
            sudo cp -r "/tmp/${backup_name}" "${APP_DIR}"
        sudo systemctl start "${SERVICE_NAME}"
        return 1
    fi

    # Восстанавливаем права
    info "Восстановление прав..."
    sudo chown -R lms:lms "${APP_DIR}"
    sudo chmod 600 "${APP_DIR}/.env" 2>/dev/null || true

    # Установка зависимостей
    info "Установка зависимостей..."
    sudo -H -u lms sh -c "cd ${APP_DIR} && npm install --omit=dev" 2>&1 || {
        warn "npm install failed"
    }

    # Перезапуск
    info "Перезапуск сервиса..."
    sudo systemctl restart "${SERVICE_NAME}"

    # Проверка запуска
    sleep 3
    if sudo systemctl is-active --quiet "${SERVICE_NAME}"; then
        success "Обновление завершено успешно!"
        info "Версия: $(sudo -H -u lms git -C ${APP_DIR} log --oneline -1)"
    else
        error "Сервис не запустился!"
        info "Логи: ./manage.sh logs 30"
        return 1
    fi
}

# ============================================
# 2. Перезапуск сервиса
# ============================================
cmd_restart() {
    info "Перезапуск сервиса..."
    sudo systemctl restart "${SERVICE_NAME}"
    sleep 2
    if sudo systemctl is-active --quiet "${SERVICE_NAME}"; then
        success "Сервис перезапущен"
    else
        error "Сервис не запустился!"
        info "Логи: ./manage.sh logs 30"
        return 1
    fi
}

# ============================================
# 3. Просмотр логов
# ============================================
cmd_logs() {
    printf "\nКоличество строк [50]: "
    read lines
    lines="${lines:-50}"
    info "Логи сервиса (последние ${lines} строк):"
    sudo journalctl -u "${SERVICE_NAME}" -n "${lines}" --no-pager
}

# ============================================
# 4. Проверка статуса
# ============================================
cmd_status() {
    printf "\n"
    info "=== Статус сервиса LMS ==="
    sudo systemctl status "${SERVICE_NAME}" --no-pager || true
    printf "\n"

    info "=== Статус менеджера ==="
    sudo systemctl status "${MANAGER_SERVICE}" --no-pager || true
    printf "\n"

    info "=== Состояние БД ==="
    tables=$(sudo -u postgres psql -d "${DB_NAME}" -tAc "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'" 2>/dev/null || echo "0")
    info "Таблиц: ${tables}"

    info "=== Размер БД ==="
    sudo -u postgres psql -d "${DB_NAME}" -c "SELECT pg_size_pretty(pg_database_size('${DB_NAME}'));" 2>/dev/null || true
    printf "\n"

    info "=== Свободное место ==="
    df -h /opt/lms 2>/dev/null || df -h /
    printf "\n"

    info "=== Процесс Node.js ==="
    ps aux | grep "node server.js" | grep -v grep || echo "  Не запущен"
    ps aux | grep "lms-manager" | grep -v grep || echo "  Менеджер не запущен"
    printf "\n"

    info "=== Порты ==="
    sudo ss -tlnp | grep 3000 || echo "  3000 (LMS) — не слушается"
    sudo ss -tlnp | grep 8080 || echo "  8080 (Manager) — не слушается"
}

# ============================================
# Главное меню
# ============================================
show_menu() {
    printf "\n"
    printf "${CYAN}============================================${NC}\n"
    printf "${CYAN}  Workstud LMS — Управление сервером${NC}\n"
    printf "${CYAN}============================================${NC}\n"
    printf "\n"
    printf "  1) Обновить код\n"
    printf "  2) Перезапустить LMS\n"
    printf "  3) Просмотр логов\n"
    printf "  4) Проверка статуса\n"
    printf "  5) Выход\n"
    printf "\n"
    printf '%s' "  Выбор (1-5): "
}

# ============================================
# Главный цикл
# ============================================
while true; do
    show_menu
    read choice

    case "$choice" in
        1) cmd_update ;;
        2) cmd_restart ;;
        3) cmd_logs ;;
        4) cmd_status ;;
        5)
            printf "\n${BLUE}[INFO]${NC} Выход...\n"
            exit 0
            ;;
        *)
            error "Неверный выбор. Попробуйте снова."
            ;;
    esac

    printf "\n"
    printf "Нажмите Enter для продолжения..."
    read _dummy
done
