# Segue: the documented path between any two musicians.
.PHONY: setup data store web dev test

setup:            ## install Python + web dependencies
	uv sync
	cd web && npm install

data:             ## re-fetch raw relationships from Wikidata (slow, optional: data/raw is committed)
	uv run python pipeline/fetch_wikidata.py

store:            ## rebuild segue.rl from data/raw, and export web/public/graph.json from it
	uv run python pipeline/build_graph.py --export

dev:              ## run the browser app at http://localhost:5173
	cd web && npm run dev

web:              ## production build of the browser app into web/dist
	cd web && npm run build

test:
	uv run pytest -q
