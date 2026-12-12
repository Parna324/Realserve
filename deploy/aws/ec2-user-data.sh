#!/bin/bash
# EC2 user data for Amazon Linux 2023. Installs Docker, clones the repo and
# starts the production stack. Set FRONTEND_ORIGIN below before launching.
set -euxo pipefail
FRONTEND_ORIGIN="https://realserve-frontend.vercel.app"
REPO="https://github.com/Parna324/Realserve.git"
BRANCH="aws-deploy"
# Elastic IP to build the HTTPS hostname from (leave empty to use the current public IP).
API_IP=""

# 2 GB swap so the TypeScript build fits on a 1 GB instance.
if [ ! -f /swapfile ]; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  echo '/swapfile swap swap defaults 0 0' >> /etc/fstab
fi

dnf install -y docker git
systemctl enable --now docker
mkdir -p /usr/local/lib/docker/cli-plugins
curl -fsSL "https://github.com/docker/compose/releases/latest/download/docker-compose-linux-$(uname -m)" \
  -o /usr/local/lib/docker/cli-plugins/docker-compose
chmod +x /usr/local/lib/docker/cli-plugins/docker-compose

# Public IP via IMDSv2 -> free HTTPS hostname like 1-2-3-4.sslip.io
TOKEN=$(curl -sX PUT http://169.254.169.254/latest/api/token -H "X-aws-ec2-metadata-token-ttl-seconds: 300")
IP=${API_IP:-$(curl -s -H "X-aws-ec2-metadata-token: $TOKEN" http://169.254.169.254/latest/meta-data/public-ipv4)}

[ -d /opt/collabcode ] || git clone --depth 1 -b "$BRANCH" "$REPO" /opt/collabcode
cd /opt/collabcode/deploy/aws
if [ ! -f .env ]; then
  cat > .env <<ENV
API_DOMAIN=${IP//./-}.sslip.io
FRONTEND_ORIGIN=${FRONTEND_ORIGIN}
POSTGRES_PASSWORD=$(openssl rand -hex 16)
JWT_SECRET=$(openssl rand -hex 32)
ENV
fi
docker compose -f docker-compose.prod.yml up -d --build
