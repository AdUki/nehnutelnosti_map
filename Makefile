# DomMapa: real-estate map over nehnutelnosti.sk
#
#   make                    list the targets
#   make run                run the portal in the foreground (http://127.0.0.1:8787)
#   make crawl              full download of every listing (a few hours)
#   make service-install    run it as a systemd user service, at boot
#
# Everything is plain Node (no build step); the npm scripts in package.json do the same by hand.

SHELL := /bin/bash
.DEFAULT_GOAL := help

# HOST=0.0.0.0 serves the portal to the whole LAN (no login on it).
HOST ?= 127.0.0.1
PORT ?= 8787
# The service runs the node found now, by absolute path: systemd does not see nvm's PATH.
NODE ?= $(shell command -v node)

SERVICE  := nehnutelnosti-map
UNIT_SRC := deploy/systemd/$(SERVICE).service
UNIT_DIR := $(HOME)/.config/systemd/user
UNIT     := $(UNIT_DIR)/$(SERVICE).service

BOLD := \033[1m
DIM  := \033[2m
OFF  := \033[0m

## ─── develop ─────────────────────────────────────────────────────────────────

.PHONY: install
install: check-node node_modules ## Install the dependencies (npm ci)

node_modules: package-lock.json
	@npm ci
	@touch $@

.PHONY: run
run: install ## Run the portal in the foreground (HOST=0.0.0.0 for the LAN, PORT=)
	@echo -e "$(BOLD)http://$(HOST):$(PORT)$(OFF)"
	@HOST=$(HOST) PORT=$(PORT) $(NODE) src/server.js

.PHONY: crawl
crawl: install ## Full crawl: every listing, price changes, removed ones marked inactive (hours)
	@$(NODE) scripts/crawl.js $(ARGS)

.PHONY: crawl-newest
crawl-newest: install ## Quick crawl: the newest listings in every county and category (minutes)
	@$(NODE) scripts/crawl.js --mode newest $(ARGS)

.PHONY: geocode
geocode: install ## Place listings without GPS at their street or town (Nominatim, 1 req/s)
	@$(NODE) scripts/geocode.js $(ARGS)

.PHONY: clean
clean: ## Remove node_modules (the data in data/ is kept)
	@rm -rf node_modules

.PHONY: check-node
check-node:
	@if [ -z "$(NODE)" ]; then echo -e "$(BOLD)node not found.$(OFF) Node 22.5+ is needed (node:sqlite)."; exit 1; fi

## ─── service ─────────────────────────────────────────────────────────────────

.PHONY: service-install
service-install: install ## Install and start the systemd user service (HOST=, PORT= are baked in)
	@mkdir -p $(UNIT_DIR)
	@sed -e 's|@DIR@|$(CURDIR)|g' -e 's|@NODE@|$(NODE)|g' \
	     -e 's|@HOST@|$(HOST)|g' -e 's|@PORT@|$(PORT)|g' $(UNIT_SRC) > $(UNIT)
	@systemctl --user daemon-reload
	@systemctl --user enable --now $(SERVICE)
	@systemctl --user restart $(SERVICE)
	@echo -e "$(BOLD)http://$(HOST):$(PORT)$(OFF)  $(DIM)$(UNIT)$(OFF)"
	@if [ "$$(loginctl show-user $$USER -p Linger --value 2>/dev/null)" != yes ]; then \
	  echo -e "$(DIM)It starts when you log in. To start it at boot:  loginctl enable-linger $$USER$(OFF)"; fi

.PHONY: service-uninstall
service-uninstall: ## Stop the service and remove it
	@systemctl --user disable --now $(SERVICE) 2>/dev/null || true
	@rm -f $(UNIT)
	@systemctl --user daemon-reload
	@echo "removed"

.PHONY: start stop restart status logs
start: ## Start the service
	@systemctl --user start $(SERVICE)
stop: ## Stop the service
	@systemctl --user stop $(SERVICE)
restart: ## Restart the service (after a git pull, say)
	@systemctl --user restart $(SERVICE)
status: ## Show whether the service runs, and its last log lines
	@systemctl --user status $(SERVICE) --no-pager || true
logs: ## Follow the service's log
	@journalctl --user -u $(SERVICE) -f

.PHONY: help
help:
	@echo -e "$(BOLD)DomMapa$(OFF)  $(DIM)http://$(HOST):$(PORT)$(OFF)"
	@awk 'BEGIN {FS = ":.*## "} \
	     /^## ─/ { gsub(/## /,""); printf "\n\033[2m%s\033[0m\n", $$0; next } \
	     /^[a-zA-Z_-]+:.*?## / { printf "  \033[1m%-18s\033[0m %s\n", $$1, $$2 }' $(MAKEFILE_LIST)
	@echo -e "\n$(DIM)Vars: HOST=$(HOST)  PORT=$(PORT)  NODE=$(NODE)  ARGS=\"--county bratislavsky-kraj --no-geocode ...\" (crawl, geocode)$(OFF)\n"
