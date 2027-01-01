# syntax=docker/dockerfile:1@sha256:4edf897a3ffa55b89f906fc8cc78afdb3f1834cc9c7083565e611a8a7d5fe99e

ARG PHP_IMAGE=php:8.5-apache-bookworm@sha256:dbc0a3eb85e639cc8158ae74e83448064473a7fa78e90a1b0dfb7c4ee14497e3
ARG COMPOSER_IMAGE=composer:2@sha256:8de2184c6de224f4689e8f80ed5f5edaf0030b6b8b7839a22a2bcb6722ac87d0
ARG NODE_IMAGE=node:26-bookworm-slim@sha256:add5c17c14752c54d2f3d519ec46a3815684d41c33f198bcb09fb998f7dcbf68

FROM ${NODE_IMAGE} AS browser-assets
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY public ./public
COPY scripts/sync-browser-vendor.mjs ./scripts/sync-browser-vendor.mjs
COPY scripts/bundle-mirador.mjs ./scripts/bundle-mirador.mjs
COPY scripts/vendor ./scripts/vendor
RUN npm run vendor:check

FROM ${COMPOSER_IMAGE} AS composer-bin

FROM ${PHP_IMAGE} AS php-base
SHELL ["/bin/sh", "-eux", "-c"]
# The dated Debian snapshot makes the reviewed native package set repeatable;
# base images and application dependency graphs are independently digest/lock pinned.
# A single deterministic compile job avoids architecture-dependent scheduling
# and keeps peak build memory bounded on both native release workers.
RUN printf '%s\n' \
      'deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/20261107T000000Z bookworm main' \
      'deb [check-valid-until=no] http://snapshot.debian.org/archive/debian-security/20261107T000000Z bookworm-security main' \
      > /etc/apt/sources.list \
    && rm -f /etc/apt/sources.list.d/* \
    && apt-get -o Acquire::Check-Valid-Until=false update \
    && apt-get install -y --no-install-recommends \
      curl imagemagick libicu-dev libmagickwand-dev libonig-dev libzip-dev mariadb-client \
      tesseract-ocr tesseract-ocr-deu tesseract-ocr-eng unzip \
    && docker-php-ext-install -j1 intl mbstring mysqli pcntl pdo_mysql zip \
    && php -r 'exit(extension_loaded("Zend OPcache") ? 0 : 1);' \
    && pecl install imagick-3.8.1 \
    && docker-php-ext-enable imagick \
    && a2enmod headers proxy proxy_http proxy_wstunnel rewrite \
    && groupadd --gid 10001 yenda \
    && useradd --uid 10001 --gid 10001 --home-dir /app --no-create-home --shell /usr/sbin/nologin yenda \
    && apt-mark manual curl imagemagick libicu72 libmagickwand-6.q16-6 libonig5 libzip4 mariadb-client tesseract-ocr tesseract-ocr-deu tesseract-ocr-eng \
    && apt-get purge -y --auto-remove libicu-dev libmagickwand-dev libonig-dev libzip-dev \
    && rm -rf /var/lib/apt/lists/* /tmp/pear

FROM php-base AS php-dependencies
WORKDIR /app
COPY --from=composer-bin /usr/bin/composer /usr/local/bin/composer
COPY composer.json composer.lock symfony.lock ./
COPY src ./src
RUN composer install \
      --no-dev --no-interaction --no-progress --no-scripts --prefer-dist \
      --classmap-authoritative \
    && composer clear-cache

FROM php-base AS runtime
ARG YENDA_VERSION=development
ARG YENDA_BUILD=0
ARG YENDA_SOURCE_URL=https://github.com/jmloebel/yenda
ARG YENDA_SOURCE_REVISION=unknown
ARG YENDA_CREATED=1970-01-01T00:00:00Z
ARG SOURCE_DATE_EPOCH=0
LABEL org.opencontainers.image.title="Yenda" \
      org.opencontainers.image.description="Legacy-compatible Yenda research and publication application" \
      org.opencontainers.image.version="${YENDA_VERSION}" \
      org.opencontainers.image.created="${YENDA_CREATED}" \
      org.opencontainers.image.source="${YENDA_SOURCE_URL}" \
      org.opencontainers.image.revision="${YENDA_SOURCE_REVISION}" \
      org.opencontainers.image.licenses="Apache-2.0" \
      eu.yenda.build="${YENDA_BUILD}"

ENV APP_ENV=prod \
    APP_DEBUG=0 \
    APACHE_RUN_USER=yenda \
    APACHE_RUN_GROUP=yenda \
    APACHE_RUN_DIR=/tmp/apache2 \
    APACHE_LOCK_DIR=/tmp/apache2 \
    APACHE_PID_FILE=/tmp/apache2/apache2.pid \
    APACHE_LOG_DIR=/tmp/apache2 \
    YENDA_VERSION=${YENDA_VERSION} \
    YENDA_BUILD=${YENDA_BUILD} \
    SOURCE_DATE_EPOCH=${SOURCE_DATE_EPOCH} \
    YENDA_CONTAINER=1

WORKDIR /app
COPY --from=php-dependencies /app/vendor ./vendor
COPY --from=browser-assets /build/public ./public
COPY bin ./bin
COPY config ./config
COPY migrations ./migrations
COPY resources ./resources
COPY src ./src
COPY composer.json composer.lock symfony.lock ./
COPY docker/php/container.env ./.env
COPY docker/apache/yenda.conf /etc/apache2/sites-available/000-default.conf
COPY docker/php/yenda.ini /usr/local/etc/php/conf.d/99-yenda.ini
COPY docker/bin/yenda-bootstrap /usr/local/bin/yenda-bootstrap
COPY docker/bin/yenda-entrypoint /usr/local/bin/yenda-entrypoint
COPY docker/bin/yenda-health /usr/local/bin/yenda-health
COPY docker/bin/yenda-setup-proof /usr/local/bin/yenda-setup-proof
COPY docker/ops/yenda-ops.php /usr/local/bin/yenda-ops
RUN chmod 0555 /usr/local/bin/yenda-bootstrap /usr/local/bin/yenda-entrypoint /usr/local/bin/yenda-health /usr/local/bin/yenda-setup-proof /usr/local/bin/yenda-ops \
    && mkdir -p var/cache var/log var/sessions \
    && chown -R 10001:10001 var \
    && find /app -xdev -type d -exec chmod 0555 {} + \
    && find /app -xdev -type f -exec chmod 0444 {} + \
    && chmod 0555 bin/console public/index.php

USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/yenda-entrypoint"]
CMD ["web"]
