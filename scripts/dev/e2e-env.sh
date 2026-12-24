# Sourced by scripts/dev/run-e2e.sh and scripts/dev/build-e2e-bundle.sh: the
# emulator settings of an e2e run. Every value is a fixed emulator or demo
# value; no secrets.
export EVENT_FIREBASE_PROJECT_ID="${EVENT_FIREBASE_PROJECT_ID:-demo-run-of-show}"
export EVENT_FIREBASE_REGION="${EVENT_FIREBASE_REGION:-us-central1}"
export EVENT_SLUG="e2e-suite"
export EVENT_EMAIL_PROVIDER=console
export EVENT_TICKETING_PROVIDER=manual
# A site that runs only small events sells no tickets, as the provisioner sets it.
if [[ "${PLAYWRIGHT_ORGANIZATION_SITE:-}" == true ]]; then export EVENT_TICKETING_PROVIDER=none; fi
export EVENT_OPERATOR_NOTIFIER=none
export EVENT_STORAGE_BUCKET="${EVENT_FIREBASE_PROJECT_ID}.appspot.com"
export FUNCTIONS_EMULATOR=true
# Bounds the Functions emulator's idle workers (#1436); see the file.
export NODE_OPTIONS="--require \"$PWD/scripts/dev/emulator-worker-cap.cjs\"${NODE_OPTIONS:+ $NODE_OPTIONS}"

# The emulator starts one node process for each function that is called, and that
# process first loads the Firebase CLI's own code, which a deployed function does
# not. On a busy machine this held a first call for 3 to 9 seconds, so a page
# still waited when its spec gave up (#2625). With the compiled code kept, the
# same calls took about 2 seconds.
export NODE_COMPILE_CACHE="$PWD/node_modules/.cache/node-compile"

# Runs one command inside the e2e emulators. The built bundle is served on a
# second origin (e2e/bundle.mjs), so the functions accept it too.
e2e_emulators() {
  node scripts/dev/emulators.cjs exec \
    --only firestore,storage,auth,functions \
    --project "$EVENT_FIREBASE_PROJECT_ID" \
    --app-url-env EVENT_PUBLIC_URL \
    --origins-env EVENT_ALLOWED_ORIGINS \
    "$1"
}
