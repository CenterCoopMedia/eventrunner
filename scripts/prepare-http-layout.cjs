'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { layout } = require('../functions/src/core/httpLayout.json');
const { buildFunctionLayout, ROUTES_FILE } = require('../functions/src/core/functionLayout.cjs');

const functionsDir = path.join(__dirname, '..', 'functions');

function generateHttpRoutes(projectId) {
  if (!projectId) throw new Error('A Firebase project is required to generate HTTP routes.');
  process.env.GCLOUD_PROJECT = projectId;
  process.env.FUNCTIONS_CONTROL_API = 'true';
  require('../functions/src/core/loadDeployEnv.cjs').loadDeployEnv();
  if (process.env.EVENT_HTTP_LAYOUT !== layout) throw new Error('This project has no grouped HTTP layout.');
  if (!process.env.EVENT_STORAGE_BUCKET) throw new Error('A storage bucket is required to generate HTTP routes.');
  process.env.FIREBASE_CONFIG = JSON.stringify({ projectId, storageBucket: process.env.EVENT_STORAGE_BUCKET });
  // Read the direct exports to build the map that grouped discovery checks.
  process.env.EVENT_HTTP_LAYOUT = '';
  const direct = require('../functions/index.js');
  return buildFunctionLayout(direct);
}

if (require.main === module) {
  const routes = generateHttpRoutes(process.argv[2]);
  fs.writeFileSync(path.join(functionsDir, ROUTES_FILE), `${JSON.stringify(routes)}\n`);
}

module.exports = { generateHttpRoutes };
