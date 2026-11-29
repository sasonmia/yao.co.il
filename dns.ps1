# Connects yao.co.il to the Yuli CloudFront site using Route 53 + ACM. Run the steps in this order:
#   .\dns.ps1 zone      -> creates the Route 53 hosted zone and prints 4 nameservers (set them at LiveDNS)
#   .\dns.ps1 cert      -> requests the HTTPS certificate (us-east-1), adds its validation records, waits until issued
#   (then deploy with the certificate:  $env:DOMAIN="yao.co.il"; $env:CERT_ARN="<printed ARN>"; .\deploy.ps1)
#   .\dns.ps1 records   -> points yao.co.il and www.yao.co.il to the CloudFront distribution
param([Parameter(Mandatory = $true)][ValidateSet('zone', 'cert', 'records')][string]$Step)
$ErrorActionPreference = 'Stop'
if (-not $env:AWS_PROFILE) { $env:AWS_PROFILE = 'yuli' }
$Domain = 'yao.co.il'
$CfZone = 'Z2FDTNDATAQYW2'   # fixed hosted-zone id of every CloudFront distribution (for alias records)

function Check($what) { if ($LASTEXITCODE -ne 0) { throw "Failed: $what" } }
function ZoneId {
  $id = aws route53 list-hosted-zones-by-name --dns-name $Domain --query "HostedZones[?Name=='$Domain.'].Id | [0]" --output text
  Check 'list hosted zones'
  if ($id -and $id -ne 'None') { return $id.Replace('/hostedzone/', '') }
  return $null
}
function ChangeRecords($zone, $changes) {
  $json = @{ Changes = $changes } | ConvertTo-Json -Depth 12
  $f = Join-Path $env:TEMP 'yuli-r53.json'
  [IO.File]::WriteAllText($f, $json)                      # UTF-8 without BOM
  aws route53 change-resource-record-sets --hosted-zone-id $zone --change-batch "file://$f" | Out-Null
  Check 'route53 change-resource-record-sets'
}
function NameServers($zone) { aws route53 get-hosted-zone --id $zone --query 'DelegationSet.NameServers' --output text }

switch ($Step) {
  'zone' {
    $zone = ZoneId
    if (-not $zone) {
      aws route53 create-hosted-zone --name $Domain --caller-reference ("yuli-" + (Get-Date -Format 'yyyyMMddHHmmss')) | Out-Null
      Check 'create hosted zone'
      $zone = ZoneId
    }
    Write-Host "`nHosted zone: $zone`nSet these 4 nameservers for $Domain at LiveDNS (replace the current ones):`n"
    (NameServers $zone) -split '\s+' | Where-Object { $_ } | ForEach-Object { Write-Host "  $_" }
    Write-Host "`nThen wait until it propagates (check:  nslookup -type=NS $Domain 8.8.8.8 ) and run:  .\dns.ps1 cert"
  }
  'cert' {
    $zone = ZoneId; if (-not $zone) { throw "Run '.\dns.ps1 zone' first" }
    $arn = aws acm list-certificates --region us-east-1 --query "CertificateSummaryList[?DomainName=='$Domain'].CertificateArn | [0]" --output text
    if (-not $arn -or $arn -eq 'None') {
      $arn = aws acm request-certificate --region us-east-1 --domain-name $Domain --subject-alternative-names "www.$Domain" --validation-method DNS --query CertificateArn --output text
      Check 'request certificate'
    }
    Write-Host "Certificate: $arn"
    $recs = @()
    for ($i = 0; $i -lt 20 -and $recs.Count -lt 2; $i++) {
      Start-Sleep -Seconds 4
      $raw = aws acm describe-certificate --region us-east-1 --certificate-arn $arn --query 'Certificate.DomainValidationOptions[].ResourceRecord' --output json
      $parsed = ConvertFrom-Json ($raw -join "`n")
      $recs = @(foreach ($r in $parsed) { if ($r) { $r } })      # foreach unrolls the array on Windows PowerShell 5.1 too
    }
    if ($recs.Count -lt 1) { throw 'Validation records are not available yet. Run this step again in a minute.' }
    $changes = $recs | Sort-Object Name -Unique | ForEach-Object {
      @{ Action = 'UPSERT'; ResourceRecordSet = @{ Name = $_.Name; Type = $_.Type; TTL = 300; ResourceRecords = @(@{ Value = $_.Value }) } }
    }
    ChangeRecords $zone @($changes)
    Write-Host 'Validation records added. Waiting for the certificate to be issued (needs the nameservers to be switched; up to ~30 minutes)...'
    aws acm wait certificate-validated --region us-east-1 --certificate-arn $arn
    Check 'certificate validation (is the nameserver change done at LiveDNS?)'
    Write-Host "`nCertificate issued. Now run:`n  `$env:DOMAIN=`"$Domain`"`n  `$env:CERT_ARN=`"$arn`"`n  .\deploy.ps1`nand then:  .\dns.ps1 records"
  }
  'records' {
    $zone = ZoneId; if (-not $zone) { throw "Run '.\dns.ps1 zone' first" }
    $cf = aws cloudformation describe-stacks --stack-name yuli --region il-central-1 --query "Stacks[0].Outputs[?OutputKey=='CloudFrontDomain'].OutputValue" --output text
    Check 'read CloudFront domain'
    $changes = @()
    foreach ($name in @($Domain, "www.$Domain")) {
      foreach ($type in @('A', 'AAAA')) {
        $changes += @{ Action = 'UPSERT'; ResourceRecordSet = @{ Name = $name; Type = $type; AliasTarget = @{ HostedZoneId = $CfZone; DNSName = $cf; EvaluateTargetHealth = $false } } }
      }
    }
    ChangeRecords $zone $changes
    Write-Host "Done: $Domain and www.$Domain now point to $cf. It can take a few minutes. Open https://$Domain"
  }
}
