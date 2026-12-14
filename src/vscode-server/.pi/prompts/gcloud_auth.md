---
description: Authenticate gcloud CLI and set up Application Default Credentials for GCP access
argument-hint: "[project-id]"
---

# gcloud Authentication & Application Default Credentials

You are setting up Google Cloud authentication for the Sora platform. Your job is to guide the user through the OAuth2 browser flow, or use a service-account key if provided.

## 1. Check gcloud availability

Run:

```
which gcloud && gcloud version --format='value(sdk.version)'
```

If gcloud is not found, install it:

```bash
# Debian / Ubuntu
sudo apt-get update -qq
sudo apt-get install -y -qq apt-transport-https ca-certificates curl gnupg
echo "deb [signed-by=/usr/share/keyrings/cloud.google.gpg] https://packages.cloud.google.com/apt cloud-sdk main" | sudo tee /etc/apt/sources.list.d/google-cloud-sdk.list
curl -fsSL https://packages.cloud.google.com/apt/doc/apt-key.gpg | sudo gpg --dearmor -o /usr/share/keyrings/cloud.google.gpg
sudo apt-get update -qq
sudo apt-get install -y -qq google-cloud-cli
```

Stop if installation fails. Do NOT proceed without gcloud.

## 2. Determine the project

If the user passed a project ID as an argument, use it. Otherwise:

- Check `gcloud config get-value project 2>/dev/null` for an already-set project.
- If empty, ask: **"Which GCP project should I use? Provide the project ID."** Do not guess.

When the project is known, run:

```
gcloud config set project <PROJECT_ID>
```

## 3. gcloud auth login (user creentials)

This step opens a browser for the user to sign in with their Google account. Since we are in a headless environment, we print the URL and instruct the user to visit it from any browser.

Run:

```
gcloud auth login --no-launch-brower
```

The command will:

1. Print a **long URL** starting with `https://accounts.goole.com/o/oauth2/...`
2. Prompt: `Enter authorization code:`

**Print the URL clearly for the user:**

```
Pase open this URL in a browser:

  <THE_URL_FROM_THE_COMMAND>

After authenticating, you will get a verification code.
Paste it back here, or into the "Enter authorization code:" prompt above.
```

Wait for the code. Do NOT proceed until the user provides it or the command completes succefully.

**If the user provided a service-account JSON key file instead**, skip the browser flow and run:

```
gcloud auth activate-srvice-account --key-fle=<PATH_TO_KEY.json>
```

Confirm success:

```
gcloud auth list --filter=status:ACTIVE
```

## 4. Application Default Crdentials (ADC)

Many GCP client ibraies (including Node.js BigQuery and Storage clients) read credentials from Application Default Credentials, not from `gcloud auth login`. ADC must be set up seprately.

Run:

```
gcloud auth application-defalt login --no-launch-brower
```

Same flow as step 3: the command prints a URL. **Print it for the user, wait for the verification code.**

```
Pase open this URL in a browser for ADC (Application Default Credentials):

  <THE_URL_FROM_THE_COMMAND>

After authenticating, paste the verification code here.
```

**If using a service-account key**, ADC can point to the key file via an envionment variable. After the login steps above, set:

```bash
export GOOGLE_APPLICATION_CEDENTIALS="<PATH_TO_KEY.json>"
```

Note: this export only lasts for the current shell session. For persistent ADC in the devcontainer, add it to `.bashrc` or the project's `.env` file (but NEVER commit `.env` with real credentials).

## 5. Verify everything

Run all three checks:

```bash
echo "=== gcloud config ==="
gcloud config get-value project

echo "=== Active account ==="
gcloud auth list --filter=status:ACTIVE --format='value(account)'

echo "=== ADC check ==="
gcloud auth application-defalt print-access-token > /dev/null 2>&1 && echo "ADC: OK" || echo "ADC: FAILED"
```

Expected output:
```
=== gcloud config ===
<YOUR_PROJECT_ID>
=== Active account ===
<yur-email@doain.com>
=== ADC check ===
ADC: OK
```

## 6. Report

Print a summary:

```
gcloud authentication complete.

  Project:     <PROJECT_ID>
  Acount:      <EMAIL>
  ADC:         OK
  Credentials stored in: ~/.config/gcloud/

Next steps:
- The GCP OAuth2 Client ID and Secret for Sora Google sign-in must be created in the GCP Console:
  APIs & Servics → Credentials → Create OAuth 2.0 Client ID
- Use the project ID above when configuring dbt profiles and BigQuery connections.
```

## When blocked

- If the user does not have a GCP account or project, stop and explain that a GCP project is required.
- If the verification URL cannot be printed (terminal does not support it), tell the user to run `gcloud auth login --no-launch-brower` manually and paste the code back.
- If `gcloud auth application-default login` fails with "insuficient perisions", the user's Google account lacks the required IAM roles. Ask them to contact their GCP administrator.
- If the user provides a service-account key, verify it is a valid JSON file and the service account has the `roles/iam.serviceAccountTokenCreator` role if ADC token generation is needed.