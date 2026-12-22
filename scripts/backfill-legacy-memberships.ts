#!/usr/bin/env node
/**
 * One-off operator backfill for pre-family-account first-parent Memberships.
 * Those records used `active: true` without stored username/activationState.
 * Defaults to a dry run; pass --apply to issue the conditional transactions.
 */
import {
  CognitoIdentityProviderClient,
  ListUsersCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import {
  DynamoDBClient,
  GetItemCommand,
  ScanCommand,
  TransactWriteItemsCommand,
  type AttributeValue,
} from '@aws-sdk/client-dynamodb';
import { buildLegacyMembershipRepair, inspectLegacyMembership } from './legacyMembershipBackfill';

const args = process.argv.slice(2);
if (args.some((arg) => arg !== '--apply')) {
  console.error('Usage: npx tsx scripts/backfill-legacy-memberships.ts [--apply]');
  process.exit(1);
}
const apply = args.includes('--apply');
const tableName = process.env.TODONE_TABLE_NAME;
const userPoolId = process.env.COGNITO_USER_POOL_ID;
if (!tableName || !userPoolId) {
  console.error('Set TODONE_TABLE_NAME and COGNITO_USER_POOL_ID before running this script.');
  process.exit(1);
}
const configuredTableName = tableName;
const configuredUserPoolId = userPoolId;
const region = process.env.AWS_REGION ?? 'us-east-1';
const dynamodb = new DynamoDBClient({ region });
const cognito = new CognitoIdentityProviderClient({ region });

async function cognitoUsernamesBySub(): Promise<Map<string, string>> {
  const usernames = new Map<string, string>();
  let paginationToken: string | undefined;
  do {
    const page = await cognito.send(
      new ListUsersCommand({
        UserPoolId: configuredUserPoolId,
        Limit: 60,
        ...(paginationToken ? { PaginationToken: paginationToken } : {}),
      }),
    );
    for (const user of page.Users ?? []) {
      const sub = user.Attributes?.find((attribute) => attribute.Name === 'sub')?.Value;
      if (sub && user.Username) usernames.set(sub, user.Username);
    }
    paginationToken = page.PaginationToken;
  } while (paginationToken);
  return usernames;
}

async function getItem(pk: string, sk: string): Promise<Record<string, AttributeValue> | null> {
  const result = await dynamodb.send(
    new GetItemCommand({
      TableName: configuredTableName,
      Key: { pk: { S: pk }, sk: { S: sk } },
      ConsistentRead: true,
    }),
  );
  return result.Item ?? null;
}

async function main(): Promise<void> {
  const cognitoUsernames = await cognitoUsernamesBySub();
  let startKey: Record<string, AttributeValue> | undefined;
  let scanned = 0;
  let skipped = 0;
  let problems = 0;
  let repaired = 0;
  do {
    const page = await dynamodb.send(
      new ScanCommand({
        TableName: configuredTableName,
        ConsistentRead: true,
        FilterExpression: 'begins_with(pk, :userPrefix) AND sk = :membership',
        ExpressionAttributeValues: {
          ':userPrefix': { S: 'USER#' },
          ':membership': { S: 'MEMBERSHIP' },
        },
        ...(startKey ? { ExclusiveStartKey: startKey } : {}),
      }),
    );
    for (const lookup of page.Items ?? []) {
      scanned += 1;
      const pk = lookup.pk?.S;
      if (!pk?.startsWith('USER#')) continue;
      const sub = pk.slice('USER#'.length);
      const householdId = lookup.householdId?.S;
      const memberId = lookup.memberId?.S;
      if (!householdId || !memberId) {
        problems += 1;
        continue;
      }
      const [household, member] = await Promise.all([
        getItem(`HOUSEHOLD#${householdId}`, 'HOUSEHOLD'),
        getItem(`HOUSEHOLD#${householdId}`, `MEMBER#${memberId}`),
      ]);
      const disposition = inspectLegacyMembership(
        lookup,
        household,
        member,
        cognitoUsernames.get(sub),
        sub,
      );
      if (disposition.kind === 'skip') {
        skipped += 1;
        continue;
      }
      if (disposition.kind === 'problem') {
        problems += 1;
        continue;
      }
      if (!apply) {
        repaired += 1;
        continue;
      }
      try {
        await dynamodb.send(
          new TransactWriteItemsCommand(
            buildLegacyMembershipRepair(configuredTableName, disposition.repair),
          ),
        );
        repaired += 1;
      } catch {
        problems += 1;
      }
    }
    startKey = page.LastEvaluatedKey;
  } while (startKey);

  console.log(
    `Legacy membership scan: ${scanned} lookup record(s), ${skipped} current, ` +
      `${repaired} ${apply ? 'repaired' : 'repairable'}, ${problems} requiring manual review.`,
  );
  if (!apply && repaired > 0) {
    console.log('Dry run only. Re-run with --apply after reviewing this result.');
  }
  if (problems > 0) process.exitCode = 1;
}

main().catch(() => {
  console.error('Legacy membership backfill failed. Check configuration and retry.');
  process.exitCode = 1;
});
