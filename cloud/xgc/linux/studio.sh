#!/bin/sh
umask 077
exec /usr/bin/python3 -I -B /root/suifeng-v12-5ef260a/startup.py </dev/null >/dev/null 2>&1
