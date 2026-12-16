#!/bin/sh
# Run once on the runner host (as root), and again after every reboot (e.g. from a systemd unit).
# Sandboxes keep internet access for package installs, but cannot reach the host itself,
# private networks (databases, other servers), or cloud metadata. Every sandbox bridge is
# named devr<hash>, so one rule set covers all of them, present and future.
set -eu

BLOCKED="10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10 169.254.0.0/16 127.0.0.0/8"

iptables -N DEVR-SANDBOX 2>/dev/null || iptables -F DEVR-SANDBOX
# Answers to connections the runner opened into a sandbox stay allowed.
iptables -A DEVR-SANDBOX -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
for net in $BLOCKED; do
  iptables -A DEVR-SANDBOX -d "$net" -j DROP
done
iptables -A DEVR-SANDBOX -j RETURN

# Traffic leaving a sandbox for anywhere else (Docker forwards it through DOCKER-USER).
iptables -C DOCKER-USER -i devr+ -j DEVR-SANDBOX 2>/dev/null || iptables -I DOCKER-USER -i devr+ -j DEVR-SANDBOX
# Traffic addressed to the host itself (its gateway address on each bridge, or its public
# address). These two rules go first in INPUT: a host firewall (ufw) that allows SSH or HTTPS
# from anywhere would otherwise let sandboxes reach those ports through the bridge.
while iptables -D INPUT -i devr+ -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT 2>/dev/null; do :; done
while iptables -D INPUT -i devr+ -j DROP 2>/dev/null; do :; done
iptables -I INPUT 1 -i devr+ -j DROP
iptables -I INPUT 1 -i devr+ -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT

# The same for IPv6, if the host routes it to sandboxes.
if command -v ip6tables >/dev/null 2>&1 && ip6tables -L DOCKER-USER >/dev/null 2>&1; then
  ip6tables -C DOCKER-USER -i devr+ -d fc00::/7 -j DROP 2>/dev/null || ip6tables -I DOCKER-USER -i devr+ -d fc00::/7 -j DROP
  ip6tables -C DOCKER-USER -i devr+ -d fe80::/10 -j DROP 2>/dev/null || ip6tables -I DOCKER-USER -i devr+ -d fe80::/10 -j DROP
fi

echo "Devr sandbox firewall in place."
