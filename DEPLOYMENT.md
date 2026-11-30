# Deploy CodeAutopsy for $0

Use **Neon Free**, **one Render Free web service**, and **Vercel Hobby** for personal or non-commercial use. Use the included domains and leave payment methods and paid add-ons unset. Render Free has 512 MB RAM, shares 750 running hours per workspace per month, and sleeps after 15 idle minutes. A wake-up can take about a minute. Neon Free includes 1 GB of storage and 100 compute-unit hours per project per month. Check usage in the provider dashboards. [Neon Free](https://neon.com/pricing) · [Render Free](https://render.com/docs/free) · [Vercel Hobby](https://vercel.com/docs/plans/hobby)

**Secret:** the full Neon connection string belongs only in Render. **Public:** the Render API URL and the Vercel origin. All example domains below show the format only.

## 1. Put the prepared revision on GitHub

**Start with CodeAutopsy-P3-complete.zip from the Codex conversation.** Extract it and open the `CodeAutopsy-P3` folder inside it. You should see `render.yaml`, `package.json`, `DEPLOYMENT.md`, and the `backend` folder together. The older `CodeAutopsy-main.zip` in Downloads is the original GitHub snapshot.

If you can access the original Codex workspace, the same prepared source is in:

```text
C:\Users\harry\Documents\Codex\2026-11-29\new-chat-3\CodeAutopsy-main
```

The prepared folder has no Git history. GitHub `main` was last verified at `1f73fed`, before the deployment changes, and did not contain `render.yaml`. Clone the GitHub repository so the upload retains its history.

1. Open the extracted `CodeAutopsy-P3` folder in File Explorer. Click the address bar, type `powershell`, and press Enter.
2. Paste this block. It creates a separate clone, checks that its GitHub baseline is the one used to prepare the ZIP, and copies the files into the clone.

```powershell
$source = (Get-Location).Path
$target = Join-Path (Split-Path -Parent $source) 'CodeAutopsy-deploy'
if (!(Test-Path (Join-Path $source 'render.yaml'))) { throw 'Open PowerShell inside the extracted CodeAutopsy-P3 folder.' }
if (Test-Path $target) { throw 'CodeAutopsy-deploy already exists. Pick a new folder name in $target.' }

git clone --branch main https://github.com/harish05-q/CodeAutopsy.git $target
if ($LASTEXITCODE -ne 0) { throw 'Clone failed. Check GitHub access and retry.' }
$head = git -C $target rev-parse HEAD
if ($head -ne '1f73fedd95f92abd02c6b4e5ab7a62444d6c0c7d') {
    throw "GitHub main has moved to $head. Review and merge the prepared changes before copying them."
}

robocopy $source $target /E /XD .git node_modules .next .venv venv analysis __pycache__ .pytest_cache /XF .env .env.* *.db *.sqlite *.sqlite3 *.tsbuildinfo next-env.d.ts
if ($LASTEXITCODE -ge 8) { throw 'File copy failed. Check the Robocopy output.' }
Set-Location $target
git status --short
```

3. Review the staged files. You should see the frontend, backend, tests, and deployment files. If you see credentials or unexpected files, stop before committing.

```powershell
git add -A
git diff --cached --stat
git diff --cached
```

4. Commit and push. If Git opens a sign-in window, use your GitHub account with write access to CodeAutopsy.

```powershell
git commit -m "Prepare CodeAutopsy for free-tier deployment"
git push origin main
git rev-parse HEAD
```

**Expected:** reload [CodeAutopsy on GitHub](https://github.com/harish05-q/CodeAutopsy) on `main`. The newest commit should match the SHA printed above. Verify `render.yaml`, `DEPLOYMENT.md`, `.python-version`, `next.config.mjs`, and `backend/requirements-render.txt` on GitHub before starting Neon. If write access or branch protection blocks the push, resolve it or push a separate branch and open a pull request. Continue after the prepared revision is on the branch you will deploy.

## 2. Create a Neon project and copy the connection string

In [Neon Console](https://console.neon.tech/), choose **Projects → New Project**. Use the **Free** plan, name the project `codeautopsy`, and select a region near your Render service. In the project dashboard, click **Connect**. Select the project's primary branch, database, and owner role, then turn **Connection pooling** off. Copy the **Connection string**.

**Expected:** the copied value begins with `postgresql://` and includes Neon’s TLS parameters, such as `sslmode=require`. Keep the full value unchanged, including any `channel_binding` parameter. If the hostname contains `-pooler`, turn pooling off and copy it again. If the role lacks permission to create or alter tables, select the database owner role. [Neon connection instructions](https://neon.com/docs/connect/connect-from-any-app)

## 3. Start the Render Blueprint deployment

In the [Render Dashboard](https://dashboard.render.com/), choose **New → Blueprint → Connect** next to the GitHub repository. Set the Blueprint name to `CodeAutopsy`, branch to `main` or your chosen branch, and Blueprint Path to `render.yaml`. Review the plan before clicking **Deploy Blueprint**. Fill the prompts in step 4 as part of this setup.

**Expected:** the plan shows one **Free** Python web service and no database, disk, or paid resources. The repository root supplies Python 3.11, the build command `pip install -r backend/requirements-render.txt`, the start command `python -m uvicorn backend.app.main:app --host 0.0.0.0 --port $PORT --workers 1`, and health path `/healthz`. The service name in the file is `codeautopsy`.

If the repository is missing, grant the Render GitHub integration access to it. If you already have a Render service, check whether the Blueprint will update it or provision a duplicate. If the review shows an unwanted duplicate, cancel and apply the same settings from `render.yaml` to the existing service under **Settings**. Connect only one service for this project to stay within the Free budget. [Render Blueprint instructions](https://render.com/docs/infrastructure-as-code)

## 4. Set the Render environment variables

On first Blueprint deploy, fill the prompts for `DATABASE_URL` and `CORS_ORIGINS`. For an existing service or later corrections, open **Render → your service → Environment**, edit the values, and choose **Save, rebuild, and deploy** if the prepared revision still needs building. Otherwise use **Save and deploy** to apply values to the existing build.

| Variable | Value and where to get it |
| --- | --- |
| `DATABASE_URL` | **Secret.** Paste the full direct connection string from Neon in step 2. |
| `CORS_ORIGINS` | **Public.** Use a JSON array containing the existing Vercel production origin, for example `["https://your-project.vercel.app"]`. Copy it from Vercel **Project → Settings → Domains**. For a new Vercel project whose domain is unknown, enter `[]` for now and finish this setting in step 6. |
| `SEMANTIC_ENABLED` | `false` from the Blueprint. Set it explicitly on a manually configured existing service. |
| `GROQ_ENABLED` | `false` from the Blueprint. Leave `GROQ_API_KEY` unset and remove any old key from this service. |
| `PORT` | Render sets it automatically. The start command reads `$PORT`. |

**Expected:** Render starts building or deploying with these settings. Use double quotes inside the CORS JSON array and omit trailing slashes, paths, and wildcards. Render rejects SQLite in this deployment. Keep `DATABASE_URL` out of GitHub, Vercel, screenshots, and terminal commands. [Render environment settings](https://render.com/docs/configure-environment-variables)

## 5. Verify startup migrations and backend health

Open **Render → your service → Deploys**. Wait for the prepared commit to go **Live**. If it is missing, choose **Manual Deploy → Deploy a specific commit** and enter the SHA from step 1. Open **Logs** and look for `Database initialized successfully.` The application runs its schema setup and migrations during startup. No separate migration command is required.

Copy the public `.onrender.com` URL from the service page. In PowerShell, substitute it for the example.

```powershell
$api = 'https://your-service.onrender.com'
curl.exe -fsS "$api/healthz"
curl.exe -fsS "$api/readyz"
```

**Expected:** both return HTTP `200`, with `{"status":"ok"}` and `{"status":"ready"}`, respectively. `/healthz` checks the process. `/readyz` checks PostgreSQL. Keep Render’s periodic health check on `/healthz`. On the first request after idle, wait about a minute and retry. If readiness still returns `503` or startup fails, recheck the Neon project, database role, and full connection string. For an existing database, back it up before switching revisions. This migration does not import old SQLite rows or reports from Render’s ephemeral disk.

## 6. Deploy the frontend to Vercel

In the [Vercel Dashboard](https://vercel.com/dashboard), select your **Hobby** workspace. For a new project, choose **Add New → Project → Import** next to the GitHub repository. Select **Next.js** and leave **Root Directory** at the repository root. In **Environment Variables** before deploying, add `NEXT_PUBLIC_API_BASE` with the value `https://your-service.onrender.com/api/v1`, using the real Render URL from step 5. Click **Deploy**.

For an existing project, use **Project → Settings → Environment Variables**. Set `NEXT_PUBLIC_API_BASE` for **Production**. Confirm **Settings → Environments → Production → Branch Tracking** matches step 1. Choose **Deployments → Create Deployment** and enter the SHA from step 1. If that revision already has a deployment, use its **⋯ → Redeploy** menu to rebuild it. The value is embedded at build time.

**Expected:** the deployment is **Ready**, the commit matches step 1, and the production domain opens the landing page. If the build rejects the URL, use HTTPS and end the URL exactly in `/api/v1`, without a trailing slash. Never add the Neon string or a Groq key to Vercel.

Copy the exact production origin from **Settings → Domains**. If it differs from the origin entered earlier or you used `[]`, update Render’s `CORS_ORIGINS` to the JSON array containing the real origin and choose **Save and deploy**. Wait for the API to go **Live** again. [Vercel project setup](https://vercel.com/docs/projects/managing-projects) · [Deploy by commit](https://vercel.com/docs/git) · [Vercel environment variables](https://vercel.com/docs/environment-variables/managing-environment-variables)

## 7. Verify frontend-to-backend connectivity

Open your Vercel production domain and click **Analyze a repository**. Confirm the URL ends in `/analyze`. Open browser DevTools with **F12 → Network**. As a quick validation check, submit `https://example.com/example/project` as the repository URL.

**Expected:** Network shows an `OPTIONS` preflight followed by a `POST` to the Render host at `/api/v1/repositories/analyze`. The preflight succeeds and the POST returns `400` with a GitHub URL validation message. Cached preflights may be absent. A browser CORS error means you should compare the page origin with the exact Render allowlist. A request to `localhost` or the wrong host means you should correct `NEXT_PUBLIC_API_BASE` and rebuild Vercel. If the API is sleeping, wait for `/healthz` and use **Retry submission** if offered.

## 8. Run a real analysis, then verify persistence and recovery

1. Submit `https://github.com/pallets/itsdangerous` with an empty ref to use its default branch. Keep **Network** open and record `repository_id` and `run_id` from the accepted response. Refresh the same tab while the run is active. **Expected:** polling resumes for that run and status becomes `completed`. If it finishes before you refresh, repeat with another small public Python repository and refresh earlier.
2. Open **Overview**, **Dependencies**, **Call graph**, **Architecture**, **Onboarding**, and **Risks**. **Expected:** each report loads for the recorded run. **Repository chat** should show that semantic features are disabled. For an explicit persisted check, open `https://your-service.onrender.com/api/v1/repositories/REPOSITORY_ID/overview?run_id=RUN_ID`, substituting the IDs and real Render host.
3. In **Render → service → Deploys**, use **Manual Deploy → Restart service** after the run completes. Wait for readiness and open the same report URL. **Expected:** the completed report still returns `200`. Then submit the same repository with ref `codeautopsy-check-missing-branch`. Verify the new run fails and the earlier explicit report and the repository’s `/overview` without a run ID still return the previous completed report. A successful restart or idle wake should retain reports in Neon even though temporary checkouts are lost.
4. To check interruption recovery, restart during an active test run. Wait at least 90 seconds after the last observed progress and poll `/api/v1/analysis/RUN_ID`. **Expected if the worker was interrupted:** `failed` with `analysis_interrupted`. A graceful restart can allow a short run to finish, so a `completed` result verifies persistence only. Retry with a new submission and confirm the earlier completed report remains available.
5. To verify idempotency, open the original POST in **Network**. Copy `Idempotency-Key` from **Headers → Request Headers** and the request JSON from **Payload → View source**. Replay the POST with the PowerShell commands below. **Expected:** the response returns the same run ID. A different valid submission during an active run should return `429` with `Retry-After`. Wait before retrying. If the UI says a submission was not confirmed after a cold start, use its retry button to preserve the key.

```powershell
$key = Read-Host 'Paste the original Idempotency-Key'
$body = Read-Host 'Paste the original one-line request JSON'
Invoke-RestMethod -Method Post -Uri "$api/api/v1/repositories/analyze" -Headers @{'Idempotency-Key' = $key} -ContentType 'application/json' -Body $body
```

If a report returns `404`, check that the repository ID and run ID match and that the run completed. If analysis drops offline, check Render **Events** and **Logs** for restarts or memory limits and retry with a smaller repository. Keep both AI flags off. Check Render **Metrics** for peak memory and the provider dashboards for quota usage before calling the deployment verified.
