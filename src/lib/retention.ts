// How long copies of people's data can stay in backups. The privacy policy and the guidelines quote
// this, so it must match what the backup job really keeps (deploy/backup/backup.sh prunes with
// `--keep-daily` and `--keep-weekly`). src/lib/retention.test.ts fails if the two ever disagree, so a
// change to the backup settings cannot leave the policy making a false promise.
//
// With 14 daily and 3 weekly snapshots, the oldest copy is 14 + 3 x 7 = 35 days old, five weeks.

export const BACKUP_KEEP_DAILY = 14;
export const BACKUP_KEEP_WEEKLY = 3;

export const BACKUP_RETENTION_DAYS = BACKUP_KEEP_DAILY + BACKUP_KEEP_WEEKLY * 7;

/** For use in a sentence: "within about 5 weeks". */
export const BACKUP_RETENTION_TEXT = `about ${Math.round(BACKUP_RETENTION_DAYS / 7)} weeks`;
