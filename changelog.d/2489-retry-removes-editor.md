### Security

- A retry of a site's build now removes the Editor role that Google gives the account that runs the site's functions. Before, only the run that created the project removed it. For a finished site, the Provision client workflow can remove only that role: it prints the plan first, and reads the permissions back after it (#2489).
