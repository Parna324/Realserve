# Deploying CollabCode on AWS (free tier)

Backend, PostgreSQL, Redis and Caddy (automatic HTTPS) run with Docker Compose on one EC2 instance. The frontend runs on AWS Amplify Hosting (or Vercel).

## Backend on EC2
1. Allocate an Elastic IP (so the address never changes).
2. Launch an Amazon Linux 2023 instance, free-tier type (`t3.micro` / `t2.micro`), 20 GB gp3, security group allowing 22 (your IP), 80 and 443 from anywhere.
3. Paste `ec2-user-data.sh` as user data (set `FRONTEND_ORIGIN` and `API_IP` to the Elastic IP first), then associate the Elastic IP with the instance right after launch.
4. API URL: `https://<ip-with-dashes>.sslip.io` — check `/api/health`.

## Frontend on Amplify
Connect the GitHub repo in Amplify Hosting, app root `frontend`, and set env vars:
- `NEXT_PUBLIC_API_URL=https://<ip-with-dashes>.sslip.io`
- `NEXT_PUBLIC_WS_URL=https://<ip-with-dashes>.sslip.io`

Then set `FRONTEND_ORIGIN` in `/opt/collabcode/deploy/aws/.env` to the Amplify URL and run `docker compose -f docker-compose.prod.yml up -d`.

## Update after a push
`cd /opt/collabcode && git pull && cd deploy/aws && docker compose -f docker-compose.prod.yml up -d --build`
