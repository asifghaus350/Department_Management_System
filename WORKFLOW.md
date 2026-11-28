# Branch Workflow

This project uses a **three-level promotion flow**:

```
personal branch  ->  dev-deploy  ->  main
```

| Branch | Purpose | Who pushes to it |
|---|---|---|
| `main` | Production / stable code | Only merges from `dev-deploy` |
| `dev-deploy` | Staging / integration & deployment | Merges from personal branches |
| `user/<name>/<date>` | Personal work on each laptop | Only that laptop/person |

## Golden rules

1. **Never commit directly to `main` or `dev-deploy`.**
2. Every laptop works on its **own personal branch**.
3. Personal branch -> Pull Request -> `dev-deploy`.
4. Test the app on `dev-deploy`.
5. When stable, `dev-deploy` -> Pull Request -> `main`.

## Daily flow (on any laptop)

### 1. Sync with the latest `dev-deploy`

```bash
git switch dev-deploy
git pull
```

### 2. Create your own branch from `dev-deploy`

Use a unique name per laptop/person, e.g. `user/asif/dec01`:

```bash
git switch -c user/asif/dec01
```

### 3. Work, commit and push your branch

```bash
git add -A
git commit -m "feat: describe your change"
git push -u origin user/asif/dec01
```

### 4. Merge your branch into `dev-deploy`

**Recommended (GitHub):** open a Pull Request from `user/asif/dec01` into `dev-deploy` and merge it.

Or locally:

```bash
git switch dev-deploy
git pull
git merge user/asif/dec01
git push origin dev-deploy
```

### 5. Promote `dev-deploy` to `main`

After testing on `dev-deploy`:

**Recommended (GitHub):** open a Pull Request from `dev-deploy` into `main` and merge it.

Or locally:

```bash
git switch main
git pull
git merge dev-deploy
git push origin main
```

## Recommended GitHub protection

To enforce this order, protect both long-lived branches:

GitHub -> Settings -> Branches -> Add branch protection rule

- **`main`**: require a pull request before merging.
- **`dev-deploy`**: require a pull request before merging.

This prevents anyone from pushing directly to `main` or `dev-deploy`.

> Note: On GitHub Free, branch protection for **private** repositories may require a paid plan. For public repositories it is free.

## Quick reference

| Task | Command |
|---|---|
| Latest `dev-deploy` | `git switch dev-deploy && git pull` |
| New personal branch | `git switch -c user/asif/dec01` |
| Push personal branch | `git push -u origin user/asif/dec01` |
| Merge to `dev-deploy` | PR on GitHub, or `git switch dev-deploy && git merge user/asif/dec01` |
| Merge to `main` | PR on GitHub, or `git switch main && git merge dev-deploy` |
| See all branches | `git branch -a` |
| Delete local branch | `git branch -d user/asif/dec01` |
