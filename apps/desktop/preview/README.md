# Design preview

The screens of the desktop application in a browser, with sample data. It is only for looking at the design: it needs no Electron, no API, and no account, and it is not part of the built application.

Start it from the repository's root, then open <http://127.0.0.1:5199/>:

```shell
npm run preview:design -w @mymandev/desktop
```

- `?scene=`: `full` (default), `signed-out`, `signing-in`, `empty`, `empty-project`, `offline`, `notes-unreadable`, `ownership-notices`, `new-version`.
- `?theme=`: `light` or `dark`. Without it, the system setting counts.
- `?screen=`: `chat`, `tasks`, `decisions`, `permissions`, `home`, `account`, `people`, `join`, `about`. The project screens need a scene with a project.
- `?panel=`: `agents` (default) or `repositories`, beside a project screen.

The buttons change the sample data. A reload brings the start of the scene back.

Vite keeps its cache in the system's temporary folder, one for each copy of the repository. `PREVIEW_CACHE_DIR` names another folder.
