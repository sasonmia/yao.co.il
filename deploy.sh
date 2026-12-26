#!/usr/bin/env bash
# Deploys Yuli to AWS Israel (Tel Aviv): API + DynamoDB + S3 + CloudFront.
# Requirements: AWS CLI v2 and AWS SAM CLI, with credentials for your AWS account.
# Optional env vars: DOMAIN=yao.co.il  CERT_ARN=<ACM cert in us-east-1>  ALERT_EMAIL=you@example.com
set -euo pipefail
cd "$(dirname "$0")"
REGION=il-central-1
STACK=yuli

# Token-signing secret: created once, kept locally (never commit it).
[ -f .yuli-admin-key ] || { openssl rand -hex 24 > .yuli-admin-key; chmod 600 .yuli-admin-key; }
[ -f .yuli-secret ] || { openssl rand -hex 32 > .yuli-secret; chmod 600 .yuli-secret; }

# No "sam build": the backend has no npm dependencies (the AWS SDK is built into the Lambda runtime).
PARAMS=("TokenSecret=$(cat .yuli-secret)" "AdminKey=$(cat .yuli-admin-key)")
[ -n "${DOMAIN:-}" ] && PARAMS+=("DomainName=$DOMAIN")
[ -n "${CERT_ARN:-}" ] && PARAMS+=("CertificateArn=$CERT_ARN")
[ -n "${GOOGLE_CLIENT_ID:-}" ] && PARAMS+=("GoogleClientId=$GOOGLE_CLIENT_ID")
[ -n "${ALERT_EMAIL:-}" ] && PARAMS+=("AlertEmail=$ALERT_EMAIL")
sam deploy --template-file infra/template.yaml \
  --stack-name "$STACK" --region "$REGION" \
  --capabilities CAPABILITY_IAM --resolve-s3 --no-confirm-changeset --no-fail-on-empty-changeset \
  --parameter-overrides "${PARAMS[@]}"

out() { aws cloudformation describe-stacks --stack-name "$STACK" --region "$REGION" \
  --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text; }
BUCKET=$(out BucketName); DIST=$(out DistributionId)

aws s3 cp index.html "s3://$BUCKET/index.html" --region "$REGION" \
  --content-type "text/html; charset=utf-8" --cache-control "no-cache"
aws s3 cp admin.html "s3://$BUCKET/admin.html" --region "$REGION" \
  --content-type "text/html; charset=utf-8" --cache-control "no-cache"
aws s3 cp privacy.html "s3://$BUCKET/privacy.html" --region "$REGION" \
  --content-type "text/html; charset=utf-8" --cache-control "no-cache"
for n in words stories listening grammar; do
  aws s3 cp "content/$n.json" "s3://$BUCKET/content/$n.json" --region "$REGION" \
    --content-type "application/json; charset=utf-8" --cache-control "no-cache"
done
# Recorded audio: file names change when the text changes, so the browser may keep them; the index must stay fresh.
aws s3 sync content/audio "s3://$BUCKET/content/audio" --region "$REGION" --exclude "*" --include "*.mp3" \
  --content-type audio/mpeg --cache-control "public,max-age=31536000,immutable" --size-only
aws s3 cp content/audio/index.json "s3://$BUCKET/content/audio/index.json" --region "$REGION" \
  --content-type "application/json; charset=utf-8" --cache-control "no-cache"
aws cloudfront create-invalidation --distribution-id "$DIST" --paths "/*" >/dev/null

echo
echo "Site:       $(out SiteUrl)"
echo "Admin page: $(out SiteUrl)/admin.html   (admin key is in .yuli-admin-key)"
echo "CNAME for DNS -> $(out CloudFrontDomain)"
