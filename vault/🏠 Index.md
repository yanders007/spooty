---
tags: [moc, index]
aliases: [Home, Accueil]
---
# 🏠 Spooty — Index du vault

> [!important] Point d'entrée pour toute IA / tout dev qui reprend le projet.
> Lire dans l'ordre : [[01 - Contexte projet]] → [[02 - Architecture]] → [[03 - Bugs connus et état]] → [[06 - Journal de session]] (dernière entrée en haut).

## Carte des notes

| Note | Contenu |
|---|---|
| [[01 - Contexte projet]] | C'est quoi Spooty, stack, commandes, env, déploiement |
| [[02 - Architecture]] | Arborescence, flux de données, files BullMQ, WebSocket |
| [[03 - Bugs connus et état]] | Bugs trouvés, leur statut (corrigé / à faire), preuves |
| [[04 - Pipeline téléchargement — inspiré Seal]] | Stratégie yt-dlp façon Seal : archive, reprise, métadonnées, longues playlists |
| [[05 - Décisions ADR]] | Décisions d'architecture prises (et pourquoi) |
| [[06 - Journal de session]] | Historique daté de ce qui a été fait — **mettre à jour à chaque session** |
| [[07 - TODO et roadmap]] | Reste à faire, priorisé |

## Règles pour les IA qui travaillent ici

1. **Lire ce vault avant de coder.** Commencer par l'index + la dernière entrée de [[06 - Journal de session]].
2. **Mettre à jour le vault après chaque changement significatif** : nouvelle entrée datée dans le journal, statut des bugs dans [[03 - Bugs connus et état]], nouvelle décision dans [[05 - Décisions ADR]].
3. Ne pas inventer de contexte : si une info n'est ni dans le code ni dans le vault, la marquer `À VÉRIFIER` dans la note concernée.
4. Le code fait foi en cas de contradiction avec le vault : corriger la note.

## Liens externes

- Repo : https://github.com/yanders007/spooty (fork de Raiper34/spooty)
- Inspiration téléchargement : https://github.com/JunkFood02/Seal (GUI Android de yt-dlp)
- yt-dlp : https://github.com/yt-dlp/yt-dlp
