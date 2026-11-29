# Deploying ATLAS

ATLAS runs as one Docker Compose stack: PostgreSQL, Neo4j, Qdrant, Redis, the API, the background worker and a Caddy web server that serves the app and gets HTTPS certificates automatically.

## Requirements

- A Linux server (Ubuntu 22.04/24.04) with **at least 4 GB RAM** and 2 vCPUs
- Ports **80** and **443** open to the internet
- A domain name pointed at the server (DNS `A` record), or a free `sslip.io` name (see below)
- A Gemini API key from https://aistudio.google.com/apikey

HTTPS is required: in production the login cookie is only sent over HTTPS.

## Steps

```bash
# 1. Install Docker
curl -fsSL https://get.docker.com | sh

# 2. Get the code
git clone https://github.com/Vaishnavi0812-hub/Atlas-RagProject.git atlas
cd atlas

# 3. Configure: replace every CHANGE_ME (generate secrets with: openssl rand -base64 48)
cp .env.production.example .env
nano .env

# 4. Start
docker compose -f docker-compose.prod.yml up -d --build
```

Open `https://<your domain>`, create an account and upload documents. The first start takes a few minutes while images build and Caddy obtains a certificate.

**No domain?** Use `sslip.io`, which maps a name to your server's IP. For server IP `203.0.113.10`, set:

```
SITE_ADDRESS=203-0-113-10.sslip.io
PUBLIC_URL=https://203-0-113-10.sslip.io
```

## Operating

| Task | Command |
|---|---|
| Status | `docker compose -f docker-compose.prod.yml ps` |
| Logs | `docker compose -f docker-compose.prod.yml logs -f backend worker` |
| Update to latest code | `git pull && docker compose -f docker-compose.prod.yml up -d --build` |
| Back up PostgreSQL | `docker compose -f docker-compose.prod.yml exec postgres pg_dump -U atlas atlas > backup.sql` |
| Stop | `docker compose -f docker-compose.prod.yml down` (data is kept in volumes) |

Database migrations run automatically when the API starts. The API refuses to start if `.env` still contains development secrets or a localhost address.
