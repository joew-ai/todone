import { app } from '../../app.config';
import type { HouseholdRepository } from './model';
import { DynamoHouseholdRepository } from './repository';

let repository: HouseholdRepository | null = null;

export function getHouseholdRepository(): HouseholdRepository {
  if (repository) return repository;
  const tableName = process.env[app.tableKey];
  if (!tableName) throw new Error(`${app.tableKey} is not configured.`);
  repository = new DynamoHouseholdRepository(tableName);
  return repository;
}
