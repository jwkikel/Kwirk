# Backup helper: pg_dump (matching the server's Postgres 16) plus restic (encrypted, de-duplicated
# backups to any S3-compatible bucket or SFTP host).
FROM postgres:16-alpine
# APK_SCHEME is only for building on a network that intercepts TLS (a corporate proxy), where the
# container does not trust the proxy's certificate. Packages are still signature-checked by apk, so
# `--build-arg APK_SCHEME=http` is safe there. Leave it alone everywhere else.
ARG APK_SCHEME=https
RUN sed -i "s#https://#${APK_SCHEME}://#" /etc/apk/repositories \
 && apk add --no-cache restic curl tzdata
COPY backup.sh /usr/local/bin/megaflair-backup
# Windows checkouts can turn line endings into CRLF, which breaks a shell script on Linux.
RUN sed -i 's/\r$//' /usr/local/bin/megaflair-backup && chmod +x /usr/local/bin/megaflair-backup
ENTRYPOINT ["megaflair-backup"]
CMD ["loop"]
