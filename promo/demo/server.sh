# Runs inside a demo container
set -e
H=/home/deploy
cat >> $H/.bashrc <<'X'
export PS1='\[\e[1;32m\]\u@\h\[\e[0m\] \[\e[1;34m\]\w\[\e[0m\] $ '
alias ls='ls --color=auto' ll='ls -lh --color=auto'
X
touch $H/.hushlogin
rm -rf $H/files $H/upload
mkdir -p $H/app/current $H/app/releases/2.13.2 $H/app/releases/2.14.0 $H/app/shared $H/backups $H/logs
for f in server.js package.json Dockerfile docker-compose.yml .env.example; do head -c $((RANDOM % 9000 + 400)) /dev/zero > $H/app/current/$f; done
head -c 5242880 /dev/zero > $H/backups/orders-2026-12-16.dump
head -c 7340032 /dev/zero > $H/backups/orders-2026-12-17.dump
for f in access.log error.log worker.log; do head -c $((RANDOM * 20)) /dev/zero > $H/logs/$f; done
cat > /usr/local/bin/logs <<'X'
#!/usr/bin/env python3
import random, sys, time
random.seed(7)
paths = ['/api/orders', '/api/orders/8142', '/api/cart', '/api/products?page=2', '/health', '/api/payments', '/api/login']
start = time.mktime((2026, 12, 17, 14, 20, 5, 0, 0, 0))
def line(i):
    status = random.choice([200] * 12 + [201, 204, 304, 404, 500])
    color = 32 if status < 300 else 36 if status < 400 else 33 if status < 500 else 31
    method = random.choice(['GET'] * 4 + ['POST'])
    clock = time.strftime('%H:%M:%S', time.localtime(start + i * 0.7))
    return f'\033[90m{clock}\033[0m \033[{color}m{status}\033[0m {method:<4} {random.choice(paths):<24} \033[90m{random.randint(2, 180):>4} ms\033[0m'
for i in range(60):
    print(line(i))
i = 60
while '-f' in sys.argv:
    time.sleep(0.5); print(line(i), flush=True); i += 1
X
cat > /usr/local/bin/status <<'X'
#!/bin/sh
printf '\033[1m%-16s %-10s %-8s %s\033[0m\n' SERVICE STATE CPU MEMORY
row () { printf '%-16s \033[%sm%-10s\033[0m %-8s %s\n' "$1" "$3" "$2" "$4" "$5"; }
row api running 32 12.4% '412 MB / 1 GB'
row nginx running 32 0.8% '38 MB / 256 MB'
row redis running 32 1.1% '96 MB / 512 MB'
row queue restarting 33 0.0% '0 MB / 512 MB'
X
chmod +x /usr/local/bin/logs /usr/local/bin/status
chown -R deploy:deploy $H
