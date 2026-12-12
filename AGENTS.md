# AGENTS.md — Spooty

## Lis le vault Obsidian d'abord

Toute la mémoire du projet (contexte, architecture, bugs et statuts, pipeline de
téléchargement inspiré de Seal, décisions, journal de session, TODO) vit dans
**`vault/`** (Obsidian, Markdown + wikilinks). Avant de coder :

1. Lire `vault/🏠 Index.md` puis les notes liées (`01` → `02` → `03` → dernière entrée de `06`).
2. Après tout changement significatif, mettre à jour le vault : entrée datée dans
   `vault/06 - Journal de session.md` (en haut), statuts dans `03 - Bugs connus et état.md`,
   nouvelle décision numérotée dans `05 - Décisions ADR.md`.
3. En cas de contradiction vault/code, le code fait foi : corriger la note.

## Commandes

- Node **20** requis (voir `.nvmrc`, ADR-1 dans le vault).
- Build complet : `npm run build` · Backend seul : `npm run build -w backend`
- Tests backend : `npm test -w backend` (jest)
- Prérequis runtime : `yt-dlp`, `ffmpeg`, `redis` sur PATH (ou Docker).
