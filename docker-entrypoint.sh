#!/bin/sh
set -eu
chown nextjs:nodejs /data
exec setpriv --reuid=nextjs --regid=nodejs --init-groups node server.js
