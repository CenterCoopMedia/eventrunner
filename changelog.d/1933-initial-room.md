### Changed

- Public pages load about 0.65 KB less compressed JavaScript before their
  first paint (#1933). The admin access check, the emailed-code sign-in step,
  the signed-in reader's profile listener and the code that changes saved
  sessions in this browser now load with the code that uses them. Sign-out
  and the cleanup after an account change still load with the first page.
