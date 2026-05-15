.PHONY: install build start dev doctor zip

install:
	npm install

build:
	npm run build

start:
	npm start

dev:
	npm run dev

doctor:
	npm run doctor

zip:
	cd .. && zip -r agent-telegram-bridge-mvp.zip agent-telegram-bridge-mvp -x 'agent-telegram-bridge-mvp/node_modules/*' 'agent-telegram-bridge-mvp/dist/*' 'agent-telegram-bridge-mvp/data/*' 'agent-telegram-bridge-mvp/.env'
