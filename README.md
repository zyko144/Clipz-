# Clipz

Replay en fond pour tes jeux (comme Medal), galerie par jeu, découpe, montages et partage — en **Tauri + Rust**, pour prendre le moins de ressources possible.

- `src-tauri/` : le cœur natif (capture ffmpeg sur la carte graphique, son WASAPI, raccourcis, manette, galerie, compte)
- `ui/` : l'interface (HTML/CSS/JS sans framework)
- `web/` : l'appli mobile en ligne (Vercel)

Nouvelle version : augmenter `version` dans `src-tauri/tauri.conf.json` et `src-tauri/Cargo.toml`, puis pousser sur `main` : GitHub Actions compile l'installateur et le publie (release `latest` = mises à jour automatiques).
