#!/bin/sh
# Configures one lab host from environment variables, then runs sshd in the foreground.
#   LAB_USER      login name (required)
#   LAB_PASSWORD  password; empty = account has no usable password
#   LAB_AUTH      password | key | totp | key+password
#   LAB_HOSTKEY   name of the key pair in /lab/hostkeys
#   LAB_KEYS      file in /lab/keys with authorized public keys (default: authorized_keys)
#   LAB_TOTP_SECRET  base32 secret for LAB_AUTH=totp
#   LAB_LARGE_FILE=1 create ~/files/large.bin (300 MB) for SFTP resume tests
set -eu

: "${LAB_USER:?}" "${LAB_AUTH:?}" "${LAB_HOSTKEY:?}"
LAB_KEYS="${LAB_KEYS:-authorized_keys}"

id "$LAB_USER" >/dev/null 2>&1 || useradd -m -s /bin/bash "$LAB_USER"
if [ -n "${LAB_PASSWORD:-}" ]; then
    echo "$LAB_USER:$LAB_PASSWORD" | chpasswd
else
    usermod -p '*' "$LAB_USER"
fi

home="/home/$LAB_USER"
install -d -m 700 -o "$LAB_USER" -g "$LAB_USER" "$home/.ssh"
install -m 600 -o "$LAB_USER" -g "$LAB_USER" "/lab/keys/$LAB_KEYS" "$home/.ssh/authorized_keys"

install -m 600 "/lab/hostkeys/$LAB_HOSTKEY" /etc/ssh/ssh_host_ed25519_key
install -m 644 "/lab/hostkeys/$LAB_HOSTKEY.pub" /etc/ssh/ssh_host_ed25519_key.pub

cfg=/etc/ssh/sshd_config.d/lab.conf
{
    echo "HostKey /etc/ssh/ssh_host_ed25519_key"
    echo "PermitRootLogin no"
    echo "AllowTcpForwarding yes"
    echo "GatewayPorts clientspecified"
    echo "AllowAgentForwarding yes"
    echo "ClientAliveInterval 30"
    echo "PrintMotd no"
    echo "Subsystem sftp internal-sftp"
    case "$LAB_AUTH" in
        password)
            echo "UsePAM yes"
            echo "PasswordAuthentication yes"
            echo "KbdInteractiveAuthentication no"
            echo "PubkeyAuthentication no"
            ;;
        key)
            echo "UsePAM yes"
            echo "PasswordAuthentication no"
            echo "KbdInteractiveAuthentication no"
            echo "PubkeyAuthentication yes"
            ;;
        key+password)
            echo "UsePAM yes"
            echo "PasswordAuthentication yes"
            echo "KbdInteractiveAuthentication no"
            echo "PubkeyAuthentication yes"
            ;;
        totp)
            echo "UsePAM yes"
            echo "PasswordAuthentication no"
            echo "PubkeyAuthentication no"
            echo "KbdInteractiveAuthentication yes"
            echo "AuthenticationMethods keyboard-interactive"
            ;;
        *) echo "unknown LAB_AUTH=$LAB_AUTH" >&2; exit 1 ;;
    esac
} > "$cfg"
# Debian's stock config already declares the sftp subsystem; a duplicate is a fatal error.
sed -i '/^Subsystem[[:space:]]\+sftp/d' /etc/ssh/sshd_config

if [ "$LAB_AUTH" = totp ]; then
    : "${LAB_TOTP_SECRET:?}"
    # Password (pam_unix via common-auth) first, then the TOTP code: two keyboard-interactive rounds.
    printf '%s\n' '@include common-auth' 'auth required pam_google_authenticator.so' > /etc/pam.d/sshd.auth
    grep -v '^@include common-auth' /etc/pam.d/sshd > /etc/pam.d/sshd.rest
    cat /etc/pam.d/sshd.auth /etc/pam.d/sshd.rest > /etc/pam.d/sshd
    rm /etc/pam.d/sshd.auth /etc/pam.d/sshd.rest
    # WINDOW_SIZE 17 tolerates clock drift between host and container; no rate limit so tests can retry.
    printf '%s\n' "$LAB_TOTP_SECRET" '" WINDOW_SIZE 17' '" TOTP_AUTH' > "$home/.google_authenticator"
    chown "$LAB_USER:$LAB_USER" "$home/.google_authenticator"
    chmod 400 "$home/.google_authenticator"
fi

# A recognisable prompt and a few files for SFTP tests.
echo "export PS1='[\u@${LAB_HOSTKEY} \W]\\$ '" >> "$home/.bashrc"
if [ ! -d "$home/files" ]; then
    install -d -o "$LAB_USER" -g "$LAB_USER" "$home/files" "$home/files/many" "$home/upload"
    echo "hello from $LAB_HOSTKEY" > "$home/files/hello.txt"
    # 4000 small files: SFTP listing responsiveness
    ( cd "$home/files/many" && i=0; while [ $i -lt 4000 ]; do : > "file-$(printf %04d $i).txt"; i=$((i+1)); done )
    # 300 MB file for the resume test, only where asked (keeps the lab's disk use down)
    if [ "${LAB_LARGE_FILE:-0}" = 1 ]; then
        head -c 314572800 /dev/urandom > "$home/files/large.bin"
        ( cd "$home/files" && sha256sum large.bin > large.bin.sha256 )
    fi
    chown -R "$LAB_USER:$LAB_USER" "$home/files" "$home/upload"
fi

exec /usr/sbin/sshd -D -e
