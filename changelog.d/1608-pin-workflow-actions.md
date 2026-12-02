### Security

- Pin every external GitHub Action in the workflows that hold write permission or cloud credentials (client deploy, decommission, Pages and attribution cleanup) to the commit its version tag names today, so a moved tag cannot change what they run. Dependabot proposes pin updates in one monthly PR (#1608).
