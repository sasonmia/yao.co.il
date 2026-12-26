# Deploys Yuli to AWS Israel (Tel Aviv, il-central-1) from Windows PowerShell.
# Requires: AWS CLI v2 + AWS SAM CLI, and a logged-in profile (aws login --profile yuli).
# Optional: $env:DOMAIN="yao.co.il"; $env:CERT_ARN="arn:aws:acm:us-east-1:..."; $env:ALERT_EMAIL="you@example.com"
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$Region = 'il-central-1'
$Stack  = 'yuli'
if (-not $env:AWS_PROFILE) { $env:AWS_PROFILE = 'yuli' }

function Check($what) { if ($LASTEXITCODE -ne 0) { throw "Failed: $what" } }
function NewKey($file, $bytes) {
  if (-not (Test-Path $file)) {
    $b = New-Object byte[] $bytes
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
    ($b | ForEach-Object { $_.ToString('x2') }) -join '' | Set-Content -NoNewline $file
  }
  (Get-Content $file -Raw).Trim()
}

Write-Host "Checking login..."
aws sts get-caller-identity --region $Region | Out-Null; Check "aws sts get-caller-identity (run: aws login --profile yuli)"

$secret   = NewKey '.yuli-secret' 32
$adminKey = NewKey '.yuli-admin-key' 24

# Remember the domain settings: set DOMAIN/CERT_ARN once, later deploys reuse them (so the domain is never dropped by mistake).
$domFile = '.yuli-domain'
if ($env:DOMAIN -and $env:CERT_ARN) { "$($env:DOMAIN)`n$($env:CERT_ARN)" | Set-Content $domFile }
elseif (-not $env:DOMAIN -and -not $env:CERT_ARN -and (Test-Path $domFile)) {
  $saved = Get-Content $domFile
  if ($saved.Count -ge 2) { $env:DOMAIN = $saved[0].Trim(); $env:CERT_ARN = $saved[1].Trim(); Write-Host "Using saved domain: $($env:DOMAIN)" }
}

# Google sign-in: set $env:GOOGLE_CLIENT_ID once, later deploys reuse it (it is public, not a secret).
if ($env:GOOGLE_CLIENT_ID) { $env:GOOGLE_CLIENT_ID | Set-Content -NoNewline '.yuli-google' }
elseif (Test-Path '.yuli-google') { $env:GOOGLE_CLIENT_ID = (Get-Content '.yuli-google' -Raw).Trim() }

# Only pass parameters that have a value (empty ones fall back to the template defaults).
$params = @("TokenSecret=$secret", "AdminKey=$adminKey")
if ($env:DOMAIN)      { $params += "DomainName=$($env:DOMAIN)" }
if ($env:CERT_ARN)    { $params += "CertificateArn=$($env:CERT_ARN)" }
if ($env:GOOGLE_CLIENT_ID) { $params += "GoogleClientId=$($env:GOOGLE_CLIENT_ID)" }
if ($env:ALERT_EMAIL) { $params += "AlertEmail=$($env:ALERT_EMAIL)" }

# No "sam build": the backend has no npm dependencies (the AWS SDK is built into the Lambda runtime).
Write-Host "Deploying stack '$Stack' to $Region (about 5-10 minutes)..."
sam deploy --template-file infra/template.yaml --stack-name $Stack --region $Region `
  --capabilities CAPABILITY_IAM --resolve-s3 --no-confirm-changeset --no-fail-on-empty-changeset `
  --parameter-overrides @params
Check "sam deploy"

function Out($k) { (aws cloudformation describe-stacks --stack-name $Stack --region $Region --query "Stacks[0].Outputs[?OutputKey=='$k'].OutputValue" --output text).Trim() }
$bucket = Out 'BucketName'; $dist = Out 'DistributionId'

aws s3 cp index.html "s3://$bucket/index.html" --region $Region --content-type "text/html; charset=utf-8" --cache-control no-cache; Check "upload index.html"
aws s3 cp admin.html "s3://$bucket/admin.html" --region $Region --content-type "text/html; charset=utf-8" --cache-control no-cache; Check "upload admin.html"
aws s3 cp privacy.html "s3://$bucket/privacy.html" --region $Region --content-type "text/html; charset=utf-8" --cache-control no-cache; Check "upload privacy.html"
foreach ($n in 'words','stories','listening','grammar') {
  aws s3 cp "content/$n.json" "s3://$bucket/content/$n.json" --region $Region --content-type "application/json; charset=utf-8" --cache-control no-cache; Check "upload $n.json"
}
# Recorded audio: file names change when the text changes, so the browser may keep them; the index must stay fresh.
aws s3 sync content/audio "s3://$bucket/content/audio" --region $Region --exclude "*" --include "*.mp3" --content-type audio/mpeg --cache-control "public,max-age=31536000,immutable" --size-only; Check "upload audio"
aws s3 cp content/audio/index.json "s3://$bucket/content/audio/index.json" --region $Region --content-type "application/json; charset=utf-8" --cache-control no-cache; Check "upload audio index"
aws cloudfront create-invalidation --distribution-id $dist --paths "/*" | Out-Null; Check "cloudfront invalidation"

Write-Host ""
Write-Host "Site:  $(Out 'SiteUrl')"
Write-Host "Admin page: $(Out 'SiteUrl')/admin.html   (admin key is in the file .yuli-admin-key)"
Write-Host "CNAME for DNS -> $(Out 'CloudFrontDomain')"
