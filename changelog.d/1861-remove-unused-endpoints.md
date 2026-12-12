### Removed

- Remove the unused `cmsUpdatePublishStatus` and `getSiteContent` endpoints. The maintenance sweep still marks a stranded publish failed, and the public site keeps reading its content from the build snapshot and the live listener (#1861).
