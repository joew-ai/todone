import { ref } from 'vue';
import { serializeCapabilities, type CapabilityKey } from '../../shared/authorizationCapabilities';
import type { CurrentMembership } from '../services/householdClient';
import type { Profile } from '../services/profileClient';
export const activeCapabilities = ref<CapabilityKey[]>([]);
export const activeMembership = ref<CurrentMembership | null>(null);
export const activeProfile = ref<Profile | null>(null);
export function applyMembershipContext(
  membership: CurrentMembership | null,
  profile: Profile | null = null,
): void {
  activeCapabilities.value = serializeCapabilities(membership?.capabilities ?? []);
  activeMembership.value = membership;
  activeProfile.value = profile;
}
