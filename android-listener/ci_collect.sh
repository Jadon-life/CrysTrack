#!/usr/bin/env bash
set -euo pipefail
mkdir -p out
cp android-listener/app/build/outputs/apk/release/app-release.apk out/CrysTrackListener.apk
cp android-listener/diag/build/outputs/apk/release/diag-release.apk out/CrysTrackDiag.apk
ls -lh out
sha256sum out/*.apk | tee out/SHA256SUMS.txt
cd out
git init -q
git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
git checkout -q -b ci/listener-apk-output
git add .
git commit -qm "Gradle-built listener + diag APKs from ${GITHUB_SHA:-unknown}"
git push -f "https://x-access-token:${GITHUB_TOKEN}@github.com/${GITHUB_REPOSITORY}.git" ci/listener-apk-output
