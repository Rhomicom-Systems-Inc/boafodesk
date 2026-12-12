#!/bin/sh
# Runs inside the vnc container: TigerVNC on port 5901 with the password
# "acceptance-vnc", and a full-screen xterm that records the keys it receives.
set -eu
apk add --no-cache tigervnc xterm font-misc-misc >/dev/null
printf 'acceptance-vnc\n' | vncpasswd -f >/tmp/passwd
chmod 600 /tmp/passwd
: >/typed/keys
Xvnc :1 -rfbport 5901 -SecurityTypes VncAuth -PasswordFile /tmp/passwd \
  -geometry 1024x768 -depth 24 -AlwaysShared -desktop acceptance &
sleep 1
# Raw mode, so every key reaches the file at once. The pointer starts over
# the xterm, so it has the keyboard focus without a window manager.
exec env DISPLAY=:1 xterm -geometry 200x70+0+0 -e sh -c 'stty raw -echo; exec cat >/typed/keys'
