import type { AttributeValue, TransactWriteItemsCommandInput } from '@aws-sdk/client-dynamodb';
import { HouseholdRole, MembershipActivationState } from '../lambdas/households/constants';
import { isValidUsername, normalizeUsername } from '../lambdas/households/familyValidation';
import { householdMemberKey, membershipLookupKey } from '../lambdas/households/keys';

type StoredItem = Record<string, AttributeValue>;

export interface LegacyMembershipRepair {
  sub: string;
  householdId: string;
  memberId: string;
  username: string;
}

export type LegacyMembershipDisposition =
  | { kind: 'skip' }
  | { kind: 'repair'; repair: LegacyMembershipRepair }
  | { kind: 'problem'; reason: string };

function stringAttribute(item: StoredItem, name: string): string | null {
  const value = item[name];
  return value && 'S' in value && typeof value.S === 'string' && value.S ? value.S : null;
}

function booleanAttribute(item: StoredItem, name: string): boolean | null {
  const value = item[name];
  return value && 'BOOL' in value && typeof value.BOOL === 'boolean' ? value.BOOL : null;
}

function hasCurrentMembershipMetadata(item: StoredItem): boolean {
  return Boolean(stringAttribute(item, 'username') && stringAttribute(item, 'activationState'));
}

/**
 * Inspects a pre-family-account first-parent lookup/member pair. The legacy shape
 * stored `active: true` instead of an activation state and did not store the
 * immutable username; resolution fails closed until both copies are backfilled.
 */
export function inspectLegacyMembership(
  lookup: StoredItem,
  household: StoredItem | null,
  member: StoredItem | null,
  cognitoUsername: string | undefined,
  sub: string,
): LegacyMembershipDisposition {
  if (
    lookup &&
    member &&
    hasCurrentMembershipMetadata(lookup) &&
    hasCurrentMembershipMetadata(member)
  ) {
    return { kind: 'skip' };
  }
  if (!household || !member)
    return { kind: 'problem', reason: 'missing household or member record' };

  const householdId = stringAttribute(lookup, 'householdId');
  const memberId = stringAttribute(lookup, 'memberId');
  const lookupRole = stringAttribute(lookup, 'role');
  const memberRole = stringAttribute(member, 'role');
  const memberIdOnMember = stringAttribute(member, 'memberId');
  const memberSub = stringAttribute(member, 'sub');
  if (
    !householdId ||
    !memberId ||
    lookupRole !== HouseholdRole.parent ||
    memberRole !== HouseholdRole.parent
  ) {
    return { kind: 'problem', reason: 'unexpected role or missing membership identifiers' };
  }
  if (
    stringAttribute(household, 'householdId') !== householdId ||
    memberIdOnMember !== memberId ||
    memberSub !== sub
  ) {
    return { kind: 'problem', reason: 'lookup, household, and member relationships differ' };
  }

  const lookupState = stringAttribute(lookup, 'activationState');
  const memberState = stringAttribute(member, 'activationState');
  if (
    (lookupState && lookupState !== MembershipActivationState.active) ||
    (memberState && memberState !== MembershipActivationState.active) ||
    (!lookupState && booleanAttribute(lookup, 'active') !== true) ||
    (!memberState && booleanAttribute(member, 'active') !== true)
  ) {
    return { kind: 'problem', reason: 'membership is not in the legacy active state' };
  }

  if (!cognitoUsername) return { kind: 'problem', reason: 'Cognito identity was not found' };
  const username = normalizeUsername(cognitoUsername);
  if (!isValidUsername(username)) {
    return { kind: 'problem', reason: 'Cognito username is outside the current username policy' };
  }
  const lookupUsername = stringAttribute(lookup, 'username');
  const memberUsername = stringAttribute(member, 'username');
  if (
    (lookupUsername && lookupUsername !== username) ||
    (memberUsername && memberUsername !== username)
  ) {
    return { kind: 'problem', reason: 'stored username differs from Cognito username' };
  }

  return { kind: 'repair', repair: { sub, householdId, memberId, username } };
}

/** Conditional two-copy update: preserves legacy `active` so rollback remains readable. */
export function buildLegacyMembershipRepair(
  tableName: string,
  repair: LegacyMembershipRepair,
): TransactWriteItemsCommandInput {
  const lookup = membershipLookupKey(repair.sub);
  const member = householdMemberKey(repair.householdId, repair.memberId);
  const updateExpression = 'SET #username = :username, #activationState = :activeState';
  const commonNames = {
    '#username': 'username',
    '#activationState': 'activationState',
    '#role': 'role',
    '#active': 'active',
    '#memberId': 'memberId',
  };
  const commonValues = {
    ':username': { S: repair.username },
    ':activeState': { S: MembershipActivationState.active },
    ':role': { S: HouseholdRole.parent },
    ':active': { BOOL: true },
    ':memberId': { S: repair.memberId },
  };
  const sharedCondition =
    'attribute_exists(pk) AND #active = :active AND #role = :role ' +
    'AND #memberId = :memberId ' +
    'AND (attribute_not_exists(#username) OR #username = :username) ' +
    'AND (attribute_not_exists(#activationState) OR #activationState = :activeState)';
  return {
    TransactItems: [
      {
        Update: {
          TableName: tableName,
          UpdateExpression: updateExpression,
          Key: { pk: { S: lookup.pk }, sk: { S: lookup.sk } },
          ConditionExpression: `${sharedCondition} AND #householdId = :householdId`,
          ExpressionAttributeNames: {
            ...commonNames,
            '#householdId': 'householdId',
          },
          ExpressionAttributeValues: {
            ...commonValues,
            ':householdId': { S: repair.householdId },
          },
        },
      },
      {
        Update: {
          TableName: tableName,
          UpdateExpression: updateExpression,
          Key: { pk: { S: member.pk }, sk: { S: member.sk } },
          ConditionExpression: `${sharedCondition} AND #sub = :sub`,
          ExpressionAttributeNames: {
            ...commonNames,
            '#sub': 'sub',
          },
          ExpressionAttributeValues: {
            ...commonValues,
            ':sub': { S: repair.sub },
          },
        },
      },
    ],
  };
}
