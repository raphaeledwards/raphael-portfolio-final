#!/usr/bin/env bash
# One-time setup, run by the project owner in Google Cloud Shell. Lets GitHub
# Actions deploy Firestore rules without a stored key: Google trusts tokens
# that GitHub signs for this repository's main branch, and nothing else.
# Safe to run again.
set -euo pipefail

PROJECT=raphael-portfolio-auth
REPO_ID=1110926393 # raphaeledwards/raphael-portfolio-final (the id can't be re-registered by someone else, a name can)
ACCOUNT="rules-deployer@${PROJECT}.iam.gserviceaccount.com"
POOL=(--project="$PROJECT" --location=global)

echo "Enabling the Google APIs this needs..."
gcloud services enable iam.googleapis.com iamcredentials.googleapis.com sts.googleapis.com firebaserules.googleapis.com --project="$PROJECT"

echo "Creating an account that can only manage Firebase rules..."
gcloud iam service-accounts describe "$ACCOUNT" --project="$PROJECT" >/dev/null 2>&1 ||
    gcloud iam service-accounts create rules-deployer --project="$PROJECT" --display-name="Firestore rules deployer (GitHub Actions)"
for attempt in 1 2 3 4 5 6; do # a new account can take a moment to become visible
    gcloud projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:$ACCOUNT" \
        --role=roles/firebaserules.admin --condition=None --quiet >/dev/null && break
    [ "$attempt" = 6 ] && exit 1
    sleep 10
done

echo "Trusting this repository's main branch..."
gcloud iam workload-identity-pools describe github "${POOL[@]}" >/dev/null 2>&1 ||
    gcloud iam workload-identity-pools create github "${POOL[@]}" --display-name="GitHub Actions"
gcloud iam workload-identity-pools providers describe portfolio "${POOL[@]}" --workload-identity-pool=github >/dev/null 2>&1 ||
    gcloud iam workload-identity-pools providers create-oidc portfolio "${POOL[@]}" --workload-identity-pool=github \
        --display-name="Portfolio repo, main branch" \
        --issuer-uri="https://token.actions.githubusercontent.com" \
        --attribute-mapping="google.subject=assertion.sub,attribute.repository_id=assertion.repository_id" \
        --attribute-condition="assertion.repository_id == '${REPO_ID}' && assertion.ref == 'refs/heads/main'"

NUMBER=$(gcloud projects describe "$PROJECT" --format="value(projectNumber)")
gcloud iam service-accounts add-iam-policy-binding "$ACCOUNT" --project="$PROJECT" \
    --role=roles/iam.workloadIdentityUser \
    --member="principalSet://iam.googleapis.com/projects/${NUMBER}/locations/global/workloadIdentityPools/github/attribute.repository_id/${REPO_ID}" >/dev/null

echo
echo "Done. Project number: $NUMBER"
