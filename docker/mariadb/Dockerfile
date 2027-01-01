ARG MARIADB_IMAGE=mariadb:11.8@sha256:c4124d1afa875e47f2892edf26b482fa54f796e2f342d3717a04ca091a22a9bd
FROM ${MARIADB_IMAGE}
ARG YENDA_VERSION=development
ARG YENDA_BUILD=0
ARG YENDA_SOURCE_URL=https://github.com/jmloebel/yenda
ARG YENDA_SOURCE_REVISION=unknown
ARG YENDA_CREATED=1970-01-01T00:00:00Z
ARG SOURCE_DATE_EPOCH=0
LABEL org.opencontainers.image.title="Yenda MariaDB" \
      org.opencontainers.image.description="Fixed-identity MariaDB runtime for Yenda" \
      org.opencontainers.image.version="${YENDA_VERSION}" \
      org.opencontainers.image.created="${YENDA_CREATED}" \
      org.opencontainers.image.source="${YENDA_SOURCE_URL}" \
      org.opencontainers.image.revision="${YENDA_SOURCE_REVISION}" \
      org.opencontainers.image.licenses="GPL-2.0-only AND Apache-2.0" \
      eu.yenda.build="${YENDA_BUILD}"
ENV SOURCE_DATE_EPOCH=${SOURCE_DATE_EPOCH}
USER root
RUN groupmod --gid 10002 mysql && usermod --uid 10002 --gid 10002 mysql
COPY 10-yenda-users.sh /docker-entrypoint-initdb.d/10-yenda-users.sh
COPY yenda-db-health /usr/local/bin/yenda-db-health
# MariaDB sources non-executable .sh initializers in the entrypoint process;
# that is required here so its guarded docker_process_sql helper is available.
RUN chmod 0444 /docker-entrypoint-initdb.d/10-yenda-users.sh \
    && chmod 0555 /usr/local/bin/yenda-db-health
USER 10002:10002
