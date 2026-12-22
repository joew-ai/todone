import { describe, expect, it } from 'vitest';
import {
  buildLegacyMembershipRepair,
  inspectLegacyMembership,
} from '../../../scripts/legacyMembershipBackfill';
import type { AttributeValue } from '@aws-sdk/client-dynamodb';

const string = (value: string): AttributeValue => ({ S: value });
const boolean = (value: boolean): AttributeValue => ({ BOOL: value });

const legacyLookup: Record<string, AttributeValue> = {
  householdId: string('house-one'),
  memberId: string('member-one'),
  role: string('parent'),
  active: boolean(true),
};
const household: Record<string, AttributeValue> = {
  householdId: string('house-one'),
  name: string('River House'),
  timezone: string('America/Chicago'),
};
const legacyMember: Record<string, AttributeValue> = {
  memberId: string('member-one'),
  sub: string('sub-one'),
  role: string('parent'),
  active: boolean(true),
};

describe('legacy membership backfill', () => {
  it('plans a conditional two-copy repair from the legacy active shape', () => {
    expect(
      inspectLegacyMembership(legacyLookup, household, legacyMember, 'Parent-One', 'sub-one'),
    ).toEqual({
      kind: 'repair',
      repair: {
        sub: 'sub-one',
        householdId: 'house-one',
        memberId: 'member-one',
        username: 'parent-one',
      },
    });
    const transaction = buildLegacyMembershipRepair('table', {
      sub: 'sub-one',
      householdId: 'house-one',
      memberId: 'member-one',
      username: 'parent-one',
    });
    expect(transaction.TransactItems).toHaveLength(2);
    expect(transaction.TransactItems?.[0]?.Update?.ConditionExpression).toContain(
      'attribute_exists',
    );
    expect(transaction.TransactItems?.[0]?.Update?.ExpressionAttributeNames).not.toHaveProperty(
      '#sub',
    );
    expect(transaction.TransactItems?.[1]?.Update?.ExpressionAttributeNames).not.toHaveProperty(
      '#householdId',
    );
  });

  it('skips records that already carry current membership metadata', () => {
    const current = {
      ...legacyLookup,
      username: string('parent-one'),
      activationState: string('ACTIVE'),
    };
    const currentMember = {
      ...legacyMember,
      username: string('parent-one'),
      activationState: string('ACTIVE'),
    };
    expect(
      inspectLegacyMembership(current, household, currentMember, 'parent-one', 'sub-one'),
    ).toEqual({
      kind: 'skip',
    });
  });

  it.each([
    ['inactive legacy record', { ...legacyLookup, active: boolean(false) }, legacyMember],
    ['missing member', legacyLookup, null],
    ['mismatched member sub', legacyLookup, { ...legacyMember, sub: string('other-sub') }],
    ['mismatched stored username', { ...legacyLookup, username: string('other') }, legacyMember],
  ])('fails closed for %s', (_name, lookup, member) => {
    expect(
      inspectLegacyMembership(lookup, household, member, 'parent-one', 'sub-one'),
    ).toMatchObject({ kind: 'problem' });
  });

  it('requires a Cognito username when legacy records lack one', () => {
    expect(
      inspectLegacyMembership(legacyLookup, household, legacyMember, undefined, 'sub-one'),
    ).toEqual({
      kind: 'problem',
      reason: 'Cognito identity was not found',
    });
  });
});
