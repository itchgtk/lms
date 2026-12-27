DEV/DEMO
curl -L https://fsfb.chgtk.ru/api/public/dl/lpjz9e9b/install-lms-dev.sh -o install-lms-dev.sh
sudo bash install-lms-dev.sh
Или
cd /tmp
wget -O /tmp/install-lms-dev.sh https://fsfb.chgtk.ru/api/public/dl/lpjz9e9b/install-lms-dev.sh
sudo bash /tmp/install-lms-dev.sh

PRODUCTION
curl -L https://fsfb.chgtk.ru/api/public/dl/lpjz9e9b/install-lms-prod.sh -o install-lms-prod.sh
sudo bash install-lms-prod.sh
Или
wget -O install-lms-prod.sh https://fsfb.chgtk.ru/api/public/dl/lpjz9e9b/install-lms-prod.sh && sudo bash install-lms-prod.sh