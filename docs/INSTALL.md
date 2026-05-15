# Installation guide

## 1. Prepare server user

```bash
sudo adduser agentbridge
sudo usermod -aG docker agentbridge # only if deploy uses docker
sudo mkdir -p /opt/agent-telegram-bridge /srv/projects
sudo chown -R agentbridge:agentbridge /opt/agent-telegram-bridge /srv/projects
su - agentbridge
```

## 2. Install Node.js

Use Node.js 20+.

```bash
node -v
npm -v
```

## 3. Install and authenticate an agent

Choose Claude Code or Codex CLI.

### Claude Code

```bash
curl -fsSL https://claude.ai/install.sh | bash
claude
/login
```

### Codex

```bash
npm i -g @openai/codex
codex
```

## 4. Install bridge

```bash
cd /opt/agent-telegram-bridge
npm install
cp .env.example .env
cp config/projects.yml config/projects.local.yml
nano .env
nano config/projects.local.yml
npm run build
npm run doctor
npm start
```

## 5. Run as service

```bash
sudo cp systemd/agent-telegram-bridge.service /etc/systemd/system/agent-telegram-bridge.service
sudo nano /etc/systemd/system/agent-telegram-bridge.service
sudo systemctl daemon-reload
sudo systemctl enable --now agent-telegram-bridge
```

## 6. Update

```bash
cd /opt/agent-telegram-bridge
git pull || true
npm install
npm run build
sudo systemctl restart agent-telegram-bridge
```
