import React, { useState, useEffect } from 'react';
import { useNavigate, useLocation, Link } from 'react-router-dom';
import { Case, Client, Task, Theme, UsageEvent, FirmJobTitle } from '../types';
import { CaseAccessSettings } from '../components/team/CaseAccessSettings';
import { Moon, Sun, Save, Check, Palette, LogOut, FolderCog, AlertTriangle, Cloud, HardDrive, BarChart3, Building2, ShieldCheck } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { TwoStepSettings } from '@/components/TwoStepSettings';
import { useProfile } from '@/contexts/ProfileContext';
import { useLocalFolder } from '@/contexts/LocalFolderContext';
import { useRepositories } from '@/contexts/RepositoryContext';
import { useFirm } from '@/contexts/FirmContext';
import { createCloudRepositories, fetchActiveFirmMembers } from '@/repositories/cloud';
import { pickCloudSwitchTarget } from '@/lib/cloudSwitchTarget';
import { createFilesystemRepositories } from '@/repositories/filesystem';
import { copyAllData, clearAll } from '@/repositories/migrate';
import type { Repositories } from '@/repositories/types';
import { isSupabaseConfigured, supabase } from '@/lib/supabaseClient';
import { saveHandle } from '@/lib/folderHandleStore';
import { FIRM_JOB_TITLES, firmJobTitleLabel, firmRoleLabel } from '@/lib/firmDirectory';
import { friendlyInviteError } from '@/lib/firmInvites';
import { flushUsageEvents, track } from '@/services/usageTracking';
import { RecordedEventsTable } from '@/components/RecordedEventsTable';
import { PRIVACY_POLICY_IS_DRAFT } from '@/lib/privacyPolicy';
import { summariseAiUsage, type AiUsageSummary, type AiUsageSummaryRow } from '@/lib/aiUsage';

const initialsOf = (s: string) =>
  s
    .split(/[\s@.]+/)
    .filter(Boolean)
    .map(p => p[0]!.toUpperCase())
    .slice(0, 2)
    .join('');

interface SettingsProps {
  currentTheme: Theme;
  onThemeChange: (theme: Theme) => void;
  cases: Case[];
  clients: Client[];
  tasks: Task[];
}

export const Settings: React.FC<SettingsProps> = ({ currentTheme, onThemeChange, cases, clients, tasks }) => {
  const [selectedTheme, setSelectedTheme] = useState<Theme>(currentTheme);
  const [hasChanges, setHasChanges] = useState(false);
  const [saved, setSaved] = useState(false);
  const { user, signOut } = useAuth();
  const { profile, updateProfile, refetchProfile } = useProfile();
  const location = useLocation();
  const [privacySaving, setPrivacySaving] = useState(false);
  const [privacyError, setPrivacyError] = useState<string | null>(null);
  const trackingOptOut = profile?.usageTrackingOptOut ?? false;
  const trackingBuildEnabled = import.meta.env.VITE_USAGE_TRACKING_ENABLED === 'true';

  // /settings#privacy (linked from the privacy notice): React Router doesn't scroll to hashes.
  useEffect(() => {
    if (location.hash !== '#privacy') return;
    const el = document.getElementById('privacy');
    if (el) el.scrollIntoView({ block: 'start' });
  }, [location.hash]);

  const toggleUsageSharing = async () => {
    setPrivacySaving(true);
    setPrivacyError(null);
    try {
      await updateProfile({ usageTrackingOptOut: !trackingOptOut });
    } catch (err) {
      console.error('Failed to save usage sharing setting:', err);
      setPrivacyError("Couldn't save this setting. Check your connection and try again.");
    } finally {
      setPrivacySaving(false);
    }
  };
  const { changeFolder } = useLocalFolder();
  const repositories = useRepositories();
  const { firm, role: firmRole, members: firmMembers, refreshDirectory, leaveFirm } = useFirm();
  const activeFirmMemberCount = firmMembers.filter(m => m.status === 'active').length;
  const [changingFolder, setChangingFolder] = useState(false);
  const [changeResult, setChangeResult] = useState<string | null>(null);
  const [switchingMode, setSwitchingMode] = useState(false);
  const [switchProgress, setSwitchProgress] = useState<string | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [usageEvents, setUsageEvents] = useState<UsageEvent[] | null>(null);
  // "AI usage" (Edie guardrails E2): totals from the AI limiter, in both storage modes (everyone's
  // signed in to Supabase). null while loading; 'error' if the RPC failed (e.g. not applied yet).
  const [aiUsage, setAiUsage] = useState<AiUsageSummary | 'error' | null>(null);
  const navigate = useNavigate();

  // Firm section (Step 1 · 1G.5) state.
  const myMember = firmMembers.find(m => m.userId === user?.id) ?? null;
  const [editingFirmName, setEditingFirmName] = useState(false);
  const [firmNameDraft, setFirmNameDraft] = useState('');
  const [savingFirmName, setSavingFirmName] = useState(false);
  const [firmNameError, setFirmNameError] = useState<string | null>(null);
  const [savingJobTitle, setSavingJobTitle] = useState(false);
  const [confirmingLeave, setConfirmingLeave] = useState(false);
  const [leavingFirm, setLeavingFirm] = useState(false);
  const [leaveError, setLeaveError] = useState<string | null>(null);

  useEffect(() => {
    if (firm && !editingFirmName) setFirmNameDraft(firm.name);
  }, [firm, editingFirmName]);

  const handleSaveFirmName = async () => {
    if (!firm) return;
    const trimmed = firmNameDraft.trim();
    if (!trimmed || trimmed.length > 120) {
      setFirmNameError('Firm name must be 1–120 characters.');
      return;
    }
    setSavingFirmName(true);
    setFirmNameError(null);
    try {
      const { error } = await supabase.from('firms').update({ name: trimmed }).eq('id', firm.id);
      if (error) throw error;
      await refreshDirectory();
      setEditingFirmName(false);
    } catch (err) {
      console.error('Failed to rename firm:', err);
      setFirmNameError('Could not rename the firm. Please try again.');
    } finally {
      setSavingFirmName(false);
    }
  };

  const handleJobTitleChange = async (jobTitle: FirmJobTitle | '') => {
    if (!firm || !user) return;
    setSavingJobTitle(true);
    try {
      const { error } = await supabase
        .from('firm_members')
        .update({ job_title: jobTitle || null })
        .eq('firm_id', firm.id)
        .eq('user_id', user.id);
      if (error) throw error;
      await refreshDirectory();
    } catch (err) {
      console.error('Failed to update job title:', err);
    } finally {
      setSavingJobTitle(false);
    }
  };

  const handleLeaveFirm = async () => {
    if (!firm) return;
    setLeavingFirm(true);
    setLeaveError(null);
    try {
      // leaveFirm() reloads the page on success, so there's nothing left to
      // do here in the happy path — only the last-owner error (or a network
      // failure) surfaces back to this catch.
      await leaveFirm(firm.id);
    } catch (err) {
      console.error('Failed to leave firm:', err);
      setLeaveError(friendlyInviteError(err, 'Could not leave the firm. Please try again.'));
      setLeavingFirm(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    repositories.usage.getAll().then(events => {
      if (!cancelled) setUsageEvents(events);
    }).catch(() => {
      if (!cancelled) setUsageEvents([]);
    });
    return () => { cancelled = true; };
  }, [repositories]);

  useEffect(() => {
    if (!isSupabaseConfigured) { setAiUsage('error'); return; }
    let cancelled = false;
    // Owners/admins in Cloud mode get the firm's totals; anyone else their own (decided server-side).
    const fallbackScope = profile?.storageMode === 'cloud' && (firmRole === 'owner' || firmRole === 'admin') ? 'firm' : 'user';
    supabase.rpc('ai_usage_summary').then(({ data, error }) => {
      if (cancelled) return;
      if (error) {
        console.error('Failed to load AI usage:', error.message);
        setAiUsage('error');
        return;
      }
      setAiUsage(summariseAiUsage(data as AiUsageSummaryRow[] | null, fallbackScope));
    });
    return () => { cancelled = true; };
  }, [profile?.storageMode, firmRole, firm?.id]);

  const usageStats = React.useMemo(() => {
    const events = usageEvents ?? [];
    const eligibilityEvents = events.filter(e => e.type === 'eligibility_check');
    return {
      casesCreated: events.filter(e => e.type === 'case_created').length,
      clientsCreated: events.filter(e => e.type === 'client_created').length,
      teamMembersAdded: events.filter(e => e.type === 'team_member_added').length,
      eligibilityChecks: eligibilityEvents.length,
      totalTokens: eligibilityEvents.reduce((sum, e) => sum + (e.metadata?.totalTokens ?? 0), 0),
      estimatedCostUsd: eligibilityEvents.reduce((sum, e) => sum + (e.metadata?.estimatedCostUsd ?? 0), 0),
    };
  }, [usageEvents]);

  // Lightweight post-copy sanity check: the highest-value entities must have the
  // same number of records on both sides before we flip storageMode. Returns an
  // error message describing the mismatch, or null when the counts line up.
  const verifyCopiedCounts = async (source: Repositories, dest: Repositories): Promise<string | null> => {
    const [srcClients, srcCases, srcTasks, dstClients, dstCases, dstTasks] = await Promise.all([
      source.clients.getAll(),
      source.cases.getAll(),
      source.tasks.getAll(),
      dest.clients.getAll(),
      dest.cases.getAll(),
      dest.tasks.getAll(),
    ]);
    const mismatches: string[] = [];
    if (dstClients.length !== srcClients.length) mismatches.push(`${dstClients.length} of ${srcClients.length} clients`);
    if (dstCases.length !== srcCases.length) mismatches.push(`${dstCases.length} of ${srcCases.length} cases`);
    if (dstTasks.length !== srcTasks.length) mismatches.push(`${dstTasks.length} of ${srcTasks.length} tasks`);
    if (mismatches.length === 0) return null;
    return `Copied ${mismatches.join(', ')} — nothing was switched over. Please try again.`;
  };

  const handleSwitchToCloud = async () => {
    if (!isSupabaseConfigured) {
      setSwitchError("Cloud storage isn't configured for this deployment. Contact your administrator.");
      return;
    }
    if (!window.confirm("This copies your local folder into a firm you own by yourself — reusing your current firm if you're its only member, or creating a new personal firm otherwise. It never touches a firm you share with colleagues. Anything already in that personal firm is replaced. Your local folder is left untouched as a backup. Continue?")) return;
    setSwitchError(null);
    setSwitchingMode(true);
    setSwitchProgress('Preparing...');
    try {
      // Firms are cloud-only (Step 1 · 1F). The copy below replaces the
      // destination firm's data, so it may only go into a firm this user owns
      // alone — never a shared firm current_firm_id happens to point at (e.g.
      // one they accepted an invite to while in local mode). Otherwise create
      // a fresh personal firm; they can invite colleagues into it afterwards.
      // See lib/cloudSwitchTarget.ts (Step 1 · 1G.1).
      const currentFirmId = profile?.currentFirmId ?? null;
      const currentFirmMembers = currentFirmId ? await fetchActiveFirmMembers(currentFirmId) : [];
      const target = pickCloudSwitchTarget(currentFirmId, currentFirmMembers, user!.id);
      let firmId = target.kind === 'reuse' ? target.firmId : null;
      if (!firmId) {
        const { data, error } = await supabase.rpc('create_firm', {
          firm_name: `${user?.user_metadata?.full_name || user?.email || 'My'}'s firm`,
        });
        if (error) throw error;
        firmId = data as string;
        await refetchProfile();
      }
      const cloudRepos = createCloudRepositories(user!.id, firmId);
      await clearAll(cloudRepos, entity => setSwitchProgress(`Clearing ${entity}...`));
      await copyAllData(repositories, cloudRepos, entity => setSwitchProgress(`Copying ${entity}...`));

      setSwitchProgress('Verifying...');
      const mismatch = await verifyCopiedCounts(repositories, cloudRepos);
      if (mismatch) {
        console.error('Storage mode switch to cloud aborted — copy verification failed:', mismatch);
        setSwitchError(mismatch);
        setSwitchingMode(false);
        setSwitchProgress(null);
        return;
      }

      setSwitchProgress('Finishing up...');
      try {
        await updateProfile({ storageMode: 'cloud' });
        track('storage_mode_set', { from: 'local', to: 'cloud' });
      } catch (err) {
        console.error('Copied all data to cloud but failed to update storageMode on the profile:', err);
        setSwitchError('Your data was copied to the cloud, but we could not finish switching modes. Please try again — a retry clears and recopies cleanly.');
        setSwitchingMode(false);
        setSwitchProgress(null);
        return;
      }
      await flushUsageEvents();
      window.location.reload();
    } catch (err) {
      console.error('Failed to switch storage mode to cloud:', err);
      setSwitchError('Could not switch to cloud storage. Please try again — a retry clears and recopies cleanly.');
      setSwitchingMode(false);
      setSwitchProgress(null);
    }
  };

  const handleSwitchToLocal = async () => {
    if (!('showDirectoryPicker' in window)) {
      setSwitchError('Local storage requires Chrome or Edge.');
      return;
    }
    // Local mode is single-user by construction (a linked folder belongs to
    // one person) — a multi-person firm has nowhere for its other members'
    // access to go if the data moves into one member's folder.
    if (activeFirmMemberCount > 1) {
      setSwitchError('Your firm has more than one active member, so it can\'t switch to local storage. Remove the other members first, or keep using cloud storage.');
      return;
    }
    let handle: FileSystemDirectoryHandle;
    try {
      handle = await (window as any).showDirectoryPicker({ mode: 'readwrite' });
    } catch {
      return; // user cancelled the picker
    }
    if (!window.confirm(`This replaces any Edamame data already in "${handle.name}" with a fresh copy of your cloud data. Any other files in the folder are left alone. Continue?`)) return;
    setSwitchError(null);
    setSwitchingMode(true);
    setSwitchProgress('Preparing...');
    try {
      const fsRepos = createFilesystemRepositories(handle);
      await clearAll(fsRepos, entity => setSwitchProgress(`Clearing ${entity}...`));
      await copyAllData(repositories, fsRepos, entity => setSwitchProgress(`Copying ${entity}...`));

      setSwitchProgress('Verifying...');
      const mismatch = await verifyCopiedCounts(repositories, fsRepos);
      if (mismatch) {
        console.error('Storage mode switch to local aborted — copy verification failed:', mismatch);
        setSwitchError(`${mismatch} Please try again.`);
        setSwitchingMode(false);
        setSwitchProgress(null);
        return;
      }

      setSwitchProgress('Finishing up...');
      try {
        await saveHandle(user!.id, handle);
        await updateProfile({ storageMode: 'local', linkedFolderName: handle.name, linkedAt: new Date().toISOString() });
        track('storage_mode_set', { from: 'cloud', to: 'local' });
      } catch (err) {
        console.error(`Copied all data into "${handle.name}" but failed to finish switching storageMode to local:`, err);
        setSwitchError(`Your data was copied into "${handle.name}", but we could not finish switching modes. Please try again.`);
        setSwitchingMode(false);
        setSwitchProgress(null);
        return;
      }
      await flushUsageEvents();
      window.location.reload();
    } catch (err) {
      console.error('Failed to switch storage mode to local:', err);
      setSwitchError('Could not switch to local storage. Please try again.');
      setSwitchingMode(false);
      setSwitchProgress(null);
    }
  };

  const handleChangeFolder = async () => {
    setChangingFolder(true);
    setChangeResult(null);
    try {
      const result = await changeFolder();
      if (result.outcome === 'copied') {
        setChangeResult(`Linked to "${result.folderName}" — your existing data was copied over.`);
      } else if (result.outcome === 'adopted') {
        setChangeResult(`Linked to "${result.folderName}" — that folder already had data, so it was adopted as-is.`);
      }
    } catch {
      setChangeResult('Could not access that folder. Please try again.');
    } finally {
      setChangingFolder(false);
      setTimeout(() => setChangeResult(null), 6000);
    }
  };

  const handleSignOut = async () => {
    await signOut();
    navigate('/', { replace: true });
  };

  const [signOutAll, setSignOutAll] = useState<'idle' | 'confirm' | 'failed'>('idle');
  const handleSignOutEverywhere = async () => {
    try {
      await signOut({ everywhere: true });
      navigate('/', { replace: true });
    } catch {
      setSignOutAll('failed');
    }
  };

  useEffect(() => {
    setSelectedTheme(currentTheme);
  }, [currentTheme]);

  const handleSelect = (theme: Theme) => {
    setSelectedTheme(theme);
    setHasChanges(theme !== currentTheme);
    setSaved(false);
  };

  const handleSave = () => {
    onThemeChange(selectedTheme);
    setHasChanges(false);
    setSaved(true);
    setTimeout(() => setSaved(false), 2500);
  };

  return (
    <div className="p-4 pt-16 md:pt-8 md:p-8 lg:p-10 bg-paper dark:bg-plate min-h-screen transition-colors duration-200 page-enter">
      <div className="max-w-[680px] mx-auto">
        {/* Header */}
        <div className="mb-6">
          <h1 className="text-[26px] font-extrabold tracking-[-0.035em] text-ink dark:text-plate-ink">
            Settings
          </h1>
          <p className="text-[13px] text-ink-soft dark:text-plate-ink-soft mt-1">
            Customize your workspace appearance
          </p>
        </div>

        {/* Appearance section */}
        <div className="bg-paper-2 dark:bg-plate-card rounded-xl border border-ink/15 dark:border-plate-ink/20 shadow-sm overflow-hidden">
          {/* Section header */}
          <div className="px-6 py-4 border-b border-ink/10 dark:border-plate-ink/15 flex items-center gap-3">
            <div className="w-8 h-8 rounded-xl bg-edamame/10 dark:bg-edamame/15 text-edamame-600 dark:text-edamame-400 flex items-center justify-center">
              <Palette size={16} />
            </div>
            <div>
              <h2 className="text-sm font-bold text-ink dark:text-plate-ink">Appearance</h2>
              <p className="text-xs text-ink-faint dark:text-plate-ink-faint">Choose how the interface looks.</p>
            </div>
          </div>

          <div className="p-6">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {/* Classic Light */}
              <button
                onClick={() => handleSelect('classic')}
                className={`group relative rounded-xl border-2 text-left transition-all duration-200 overflow-hidden ${
                  selectedTheme === 'classic'
                    ? 'border-edamame shadow-lg shadow-edamame/15 ring-2 ring-edamame/20'
                    : 'border-ink/15 dark:border-plate-ink/20 hover:border-edamame/40 dark:hover:border-edamame/30'
                }`}
              >
                {/* Preview area */}
                <div className="h-36 bg-gradient-to-br from-gray-50 to-gray-100 p-4 pointer-events-none">
                  {/* Mock sidebar */}
                  <div className="flex gap-2 h-full">
                    <div className="w-14 bg-edamame rounded-xl flex flex-col gap-1.5 p-2">
                      <div className="h-2 w-8 bg-white/30 rounded" />
                      <div className="h-1.5 w-6 bg-white/20 rounded" />
                      <div className="h-1.5 w-10 bg-white/20 rounded mt-1" />
                      <div className="h-1.5 w-8 bg-white/20 rounded" />
                      <div className="h-1.5 w-7 bg-white/20 rounded" />
                    </div>
                    <div className="flex-1 flex flex-col gap-2">
                      <div className="h-2.5 w-24 bg-gray-300 rounded" />
                      <div className="flex gap-1.5">
                        {[1,2,3].map(i => (
                          <div key={i} className="flex-1 bg-white rounded-lg h-12 shadow-sm border border-gray-200 p-1.5">
                            <div className="h-1 w-6 bg-edamame/30 rounded mb-1" />
                            <div className="h-2 w-4 bg-gray-300 rounded" />
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="px-4 py-3 flex items-center justify-between border-t border-gray-100">
                  <div className="flex items-center gap-2">
                    <Sun size={16} className="text-amber-500" />
                    <span className="font-semibold text-sm text-gray-900">Classic Light</span>
                  </div>
                  {selectedTheme === 'classic' && (
                    <div className="w-5 h-5 bg-edamame rounded-full flex items-center justify-center">
                      <Check size={11} strokeWidth={3} className="text-white" />
                    </div>
                  )}
                </div>
              </button>

              {/* Dark Mode */}
              <button
                onClick={() => handleSelect('dark')}
                className={`group relative rounded-xl border-2 text-left transition-all duration-200 overflow-hidden ${
                  selectedTheme === 'dark'
                    ? 'border-edamame shadow-lg shadow-edamame/15 ring-2 ring-edamame/20'
                    : 'border-ink/15 dark:border-plate-ink/20 hover:border-edamame/40 dark:hover:border-edamame/30'
                }`}
              >
                {/* Preview area */}
                <div className="h-36 bg-gradient-to-br from-slate-900 to-slate-950 p-4 pointer-events-none">
                  <div className="flex gap-2 h-full">
                    <div className="w-14 bg-edamame/70 rounded-xl flex flex-col gap-1.5 p-2">
                      <div className="h-2 w-8 bg-white/20 rounded" />
                      <div className="h-1.5 w-6 bg-white/10 rounded" />
                      <div className="h-1.5 w-10 bg-white/15 rounded mt-1" />
                      <div className="h-1.5 w-8 bg-white/10 rounded" />
                      <div className="h-1.5 w-7 bg-white/10 rounded" />
                    </div>
                    <div className="flex-1 flex flex-col gap-2">
                      <div className="h-2.5 w-24 bg-slate-600 rounded" />
                      <div className="flex gap-1.5">
                        {[1,2,3].map(i => (
                          <div key={i} className="flex-1 bg-slate-800 rounded-lg h-12 border border-slate-700 p-1.5">
                            <div className="h-1 w-6 bg-edamame/40 rounded mb-1" />
                            <div className="h-2 w-4 bg-slate-600 rounded" />
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="px-4 py-3 flex items-center justify-between bg-slate-900 border-t border-slate-800">
                  <div className="flex items-center gap-2">
                    <Moon size={16} className="text-indigo-400" />
                    <span className="font-semibold text-sm text-slate-200">Dark Mode</span>
                  </div>
                  {selectedTheme === 'dark' && (
                    <div className="w-5 h-5 bg-edamame rounded-full flex items-center justify-center">
                      <Check size={11} strokeWidth={3} className="text-white" />
                    </div>
                  )}
                </div>
              </button>
            </div>
          </div>

          {/* Footer */}
          <div className="px-6 py-4 bg-paper-2 dark:bg-plate-card/60 border-t border-ink/10 dark:border-plate-ink/15 flex items-center justify-between">
            {saved ? (
              <span className="text-xs font-semibold text-edamame-600 dark:text-edamame-400 flex items-center gap-1.5">
                <Check size={13} />
                Saved successfully
              </span>
            ) : (
              <span className="text-xs text-ink-faint dark:text-plate-ink-faint">
                {hasChanges ? 'You have unsaved changes.' : 'All changes saved.'}
              </span>
            )}
            <button
              onClick={handleSave}
              disabled={!hasChanges}
              className={`btn-press flex items-center gap-2 px-5 py-2.5 rounded-xl font-semibold text-sm transition-all ${
                hasChanges
                  ? 'bg-edamame hover:bg-edamame-600 text-white shadow-md shadow-edamame/20'
                  : 'bg-paper-2 dark:bg-plate-card text-ink-faint dark:text-plate-ink-faint cursor-not-allowed'
              }`}
            >
              <Save size={15} />
              Save Changes
            </button>
          </div>
        </div>

        {/* Data Storage section */}
        {profile?.storageMode === 'local' && (
          <div className="mt-6 bg-paper-2 dark:bg-plate-card rounded-xl border border-ink/15 dark:border-plate-ink/20 shadow-sm overflow-hidden">
            <div className="px-6 py-4 border-b border-ink/10 dark:border-plate-ink/15 flex items-center gap-3">
              <div className="w-8 h-8 rounded-xl bg-edamame/10 dark:bg-edamame/15 text-edamame-600 dark:text-edamame-400 flex items-center justify-center">
                <FolderCog size={16} />
              </div>
              <div>
                <h2 className="text-sm font-bold text-ink dark:text-plate-ink">Data Storage</h2>
                <p className="text-xs text-ink-faint dark:text-plate-ink-faint">Your clients, cases, and tasks are stored as files in this folder.</p>
              </div>
            </div>
            <div className="p-6 flex items-center justify-between gap-4">
              <div>
                <p className="text-sm font-medium text-ink dark:text-plate-ink">
                  {profile.linkedFolderName || 'No folder linked'}
                </p>
                {profile.linkedAt && (
                  <p className="text-xs text-ink-faint dark:text-plate-ink-faint mt-0.5">
                    Linked {new Date(profile.linkedAt).toLocaleString()}
                  </p>
                )}
                {changeResult && (
                  <p className="text-xs text-edamame-600 dark:text-edamame-400 mt-1.5 max-w-sm">{changeResult}</p>
                )}
              </div>
              <button
                onClick={handleChangeFolder}
                disabled={changingFolder}
                className="btn-press flex items-center gap-2 px-5 py-2.5 rounded-xl font-semibold text-sm bg-paper-2 hover:bg-paper-2/70 text-ink-soft dark:bg-plate-card dark:hover:bg-plate dark:text-plate-ink-soft transition-all disabled:opacity-50 flex-shrink-0"
              >
                <FolderCog size={15} />
                {changingFolder ? 'Changing...' : 'Change Folder'}
              </button>
            </div>
            <div className="px-6 pb-5 -mt-2 flex items-start gap-1.5 text-xs text-ink-faint dark:text-plate-ink-faint">
              <AlertTriangle size={13} className="flex-shrink-0 mt-0.5" />
              <span>If the folder you pick already has Edamame data in it, that data is adopted as-is rather than overwritten.</span>
            </div>
          </div>
        )}

        {/* Storage mode switch */}
        <div className="mt-6 bg-paper-2 dark:bg-plate-card rounded-xl border border-ink/15 dark:border-plate-ink/20 shadow-sm overflow-hidden">
          <div className="px-6 py-4 border-b border-ink/10 dark:border-plate-ink/15 flex items-center gap-3">
            <div className="w-8 h-8 rounded-xl bg-edamame/10 dark:bg-edamame/15 text-edamame-600 dark:text-edamame-400 flex items-center justify-center">
              {profile?.storageMode === 'local' ? <HardDrive size={16} /> : <Cloud size={16} />}
            </div>
            <div>
              <h2 className="text-sm font-bold text-ink dark:text-plate-ink">Storage Mode</h2>
              <p className="text-xs text-ink-faint dark:text-plate-ink-faint">
                Currently storing data {profile?.storageMode === 'local' ? 'locally in a linked folder' : 'in the cloud'}.
              </p>
            </div>
          </div>
          <div className="p-6 flex items-center justify-between gap-4">
            <p className="text-xs text-ink-soft dark:text-plate-ink-soft max-w-sm">
              {profile?.storageMode === 'local'
                ? "Switch to cloud storage to access your data from any device without a linked folder. Your local data is copied into a firm you own by yourself — reusing your current firm if you're its only member, or creating a new personal firm otherwise. It never touches a firm you share with colleagues."
                : 'Switch to local storage to keep your data as files in a folder you control (e.g. inside Dropbox or OneDrive). This overwrites any existing Edamame data in the folder you pick with your cloud copy.'}
            </p>
            {profile?.storageMode === 'local' ? (
              <button
                onClick={handleSwitchToCloud}
                disabled={switchingMode}
                className="btn-press flex items-center gap-2 px-5 py-2.5 rounded-xl font-semibold text-sm bg-paper-2 hover:bg-paper-2/70 text-ink-soft dark:bg-plate-card dark:hover:bg-plate dark:text-plate-ink-soft transition-all disabled:opacity-50 flex-shrink-0"
              >
                <Cloud size={15} />
                {switchingMode ? (switchProgress || 'Switching...') : 'Switch to Cloud'}
              </button>
            ) : (
              <button
                onClick={handleSwitchToLocal}
                disabled={switchingMode || activeFirmMemberCount > 1}
                title={activeFirmMemberCount > 1 ? "Your firm has more than one active member — local storage is single-user only." : undefined}
                className="btn-press flex items-center gap-2 px-5 py-2.5 rounded-xl font-semibold text-sm bg-paper-2 hover:bg-paper-2/70 text-ink-soft dark:bg-plate-card dark:hover:bg-plate dark:text-plate-ink-soft transition-all disabled:opacity-50 flex-shrink-0"
              >
                <HardDrive size={15} />
                {switchingMode ? (switchProgress || 'Switching...') : 'Switch to Local'}
              </button>
            )}
          </div>
          {profile?.storageMode === 'cloud' && activeFirmMemberCount > 1 && (
            <div className="px-6 pb-5 -mt-2 flex items-start gap-1.5 text-xs text-ink-faint dark:text-plate-ink-faint">
              <AlertTriangle size={13} className="flex-shrink-0 mt-0.5" />
              <span>Local storage is single-user, so it's unavailable while your firm has more than one active member.</span>
            </div>
          )}
          {switchError && (
            <div className="px-6 pb-5 -mt-2 flex items-start gap-1.5 text-xs text-red-500 dark:text-red-400">
              <AlertTriangle size={13} className="flex-shrink-0 mt-0.5" />
              <span>{switchError}</span>
            </div>
          )}
        </div>

        {/* Firm section (cloud mode only) */}
        {profile?.storageMode === 'cloud' && firm && (
          <div className="mt-6 bg-paper-2 dark:bg-plate-card rounded-xl border border-ink/15 dark:border-plate-ink/20 shadow-sm overflow-hidden">
            <div className="px-6 py-4 border-b border-ink/10 dark:border-plate-ink/15 flex items-center gap-3">
              <div className="w-8 h-8 rounded-xl bg-edamame/10 dark:bg-edamame/15 text-edamame-600 dark:text-edamame-400 flex items-center justify-center">
                <Building2 size={16} />
              </div>
              <div>
                <h2 className="text-sm font-bold text-ink dark:text-plate-ink">Firm</h2>
                <p className="text-xs text-ink-faint dark:text-plate-ink-faint">Your firm's details and your place in it.</p>
              </div>
            </div>

            <div className="p-6 space-y-5">
              {/* Firm name */}
              <div>
                <label className="block text-xs font-semibold text-ink-soft dark:text-plate-ink-soft mb-1.5">Firm name</label>
                {firmRole === 'owner' ? (
                  editingFirmName ? (
                    <div>
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          autoFocus
                          value={firmNameDraft}
                          onChange={e => { setFirmNameDraft(e.target.value); setFirmNameError(null); }}
                          maxLength={120}
                          className="focus-ring flex-1 px-3 py-2 rounded-lg border border-ink/15 dark:border-plate-ink/20 bg-paper dark:bg-plate text-sm text-ink dark:text-plate-ink outline-none"
                        />
                        <button
                          onClick={handleSaveFirmName}
                          disabled={savingFirmName || !firmNameDraft.trim()}
                          className="btn-press px-3.5 py-2 rounded-lg text-xs font-semibold bg-edamame-500 hover:bg-edamame-600 text-white transition-all disabled:opacity-50"
                        >
                          {savingFirmName ? 'Saving...' : 'Save'}
                        </button>
                        <button
                          onClick={() => { setEditingFirmName(false); setFirmNameDraft(firm.name); setFirmNameError(null); }}
                          disabled={savingFirmName}
                          className="px-3.5 py-2 rounded-lg text-xs font-medium text-ink-soft dark:text-plate-ink-soft hover:bg-black/5 dark:hover:bg-white/5 transition-all"
                        >
                          Cancel
                        </button>
                      </div>
                      {firmNameError && <p className="text-xs text-red-500 mt-1.5">{firmNameError}</p>}
                    </div>
                  ) : (
                    <div className="flex items-center gap-3">
                      <span className="text-sm font-medium text-ink dark:text-plate-ink">{firm.name}</span>
                      <button
                        onClick={() => setEditingFirmName(true)}
                        className="text-xs font-semibold text-edamame-600 dark:text-edamame-400 hover:underline"
                      >
                        Rename
                      </button>
                    </div>
                  )
                ) : (
                  <span className="text-sm font-medium text-ink dark:text-plate-ink">{firm.name}</span>
                )}
              </div>

              {/* Your role + job title */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-ink-soft dark:text-plate-ink-soft mb-1.5">Your role</label>
                  <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold bg-ink/6 dark:bg-plate-ink/10 text-ink-soft dark:text-plate-ink-soft">
                    {firmRole ? firmRoleLabel(firmRole) : '—'}
                  </span>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-ink-soft dark:text-plate-ink-soft mb-1.5" htmlFor="my-job-title">
                    Your job title
                  </label>
                  <select
                    id="my-job-title"
                    value={myMember?.jobTitle ?? ''}
                    onChange={e => handleJobTitleChange(e.target.value as FirmJobTitle | '')}
                    disabled={savingJobTitle}
                    className="focus-ring w-full px-3 py-2 rounded-lg border border-ink/15 dark:border-plate-ink/20 bg-paper dark:bg-plate text-sm text-ink dark:text-plate-ink outline-none disabled:opacity-50"
                  >
                    <option value="">Not set</option>
                    {FIRM_JOB_TITLES.map(t => (
                      <option key={t.value} value={t.value}>{t.label}</option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Member count */}
              <div className="flex items-center justify-between pt-1">
                <span className="text-xs text-ink-soft dark:text-plate-ink-soft">
                  {activeFirmMemberCount} active {activeFirmMemberCount === 1 ? 'member' : 'members'}
                </span>
                <Link to="/team-members" className="text-xs font-semibold text-edamame-600 dark:text-edamame-400 hover:underline">
                  View Team →
                </Link>
              </div>

              <CaseAccessSettings cases={cases} clients={clients} tasks={tasks} />
            </div>

            {/* Leave firm */}
            <div className="px-6 pb-6 pt-4 border-t border-ink/10 dark:border-plate-ink/15">
              {confirmingLeave ? (
                <div className="rounded-lg border border-amber-300 bg-amber-50 dark:border-amber-500/40 dark:bg-amber-500/10 px-4 py-3">
                  <p className="text-sm font-semibold text-amber-800 dark:text-amber-300 mb-1">Leave {firm.name}?</p>
                  <p className="text-xs text-amber-800/90 dark:text-amber-300/90 mb-3">
                    You'll lose access to this firm's clients, cases, and documents. This can't be undone by you —
                    someone else at the firm would need to invite you back.
                  </p>
                  {leaveError && <p className="text-xs text-red-600 dark:text-red-400 mb-3">{leaveError}</p>}
                  <div className="flex gap-2">
                    <button
                      onClick={handleLeaveFirm}
                      disabled={leavingFirm}
                      className="btn-press px-4 py-2 rounded-lg text-xs font-semibold bg-red-600 hover:bg-red-700 text-white transition-all disabled:opacity-50"
                    >
                      {leavingFirm ? 'Leaving...' : 'Leave firm'}
                    </button>
                    <button
                      onClick={() => { setConfirmingLeave(false); setLeaveError(null); }}
                      disabled={leavingFirm}
                      className="px-4 py-2 rounded-lg text-xs font-medium text-ink-soft dark:text-plate-ink-soft hover:bg-black/5 dark:hover:bg-white/5 transition-all"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  onClick={() => setConfirmingLeave(true)}
                  className="text-xs font-semibold text-red-600 dark:text-red-400 hover:underline"
                >
                  Leave firm
                </button>
              )}
            </div>
          </div>
        )}

        {/* Usage section */}
        <div className="mt-6 bg-paper-2 dark:bg-plate-card rounded-xl border border-ink/15 dark:border-plate-ink/20 shadow-sm overflow-hidden">
          <div className="px-6 py-4 border-b border-ink/10 dark:border-plate-ink/15 flex items-center gap-3">
            <div className="w-8 h-8 rounded-xl bg-edamame/10 dark:bg-edamame/15 text-edamame-600 dark:text-edamame-400 flex items-center justify-center">
              <BarChart3 size={16} />
            </div>
            <div>
              <h2 className="text-sm font-bold text-ink dark:text-plate-ink">Usage</h2>
              <p className="text-xs text-ink-faint dark:text-plate-ink-faint">A summary of your activity on this account.</p>
            </div>
          </div>
          <div className="p-6 grid grid-cols-2 sm:grid-cols-3 gap-4">
            {[
              { label: 'Cases created', value: usageStats.casesCreated },
              { label: 'Clients created', value: usageStats.clientsCreated },
              { label: 'Team members added', value: usageStats.teamMembersAdded },
              { label: 'Eligibility checks run', value: usageStats.eligibilityChecks },
              { label: 'Gemini tokens used', value: usageStats.totalTokens.toLocaleString() },
              { label: 'Estimated AI cost', value: `$${usageStats.estimatedCostUsd.toFixed(2)}` },
            ].map(stat => (
              <div key={stat.label} className="rounded-lg bg-paper-2 dark:bg-plate-card/60 p-4">
                <div className="text-xl font-extrabold text-ink dark:text-plate-ink">
                  {usageEvents === null ? '—' : stat.value}
                </div>
                <div className="text-xs text-ink-soft dark:text-plate-ink-soft mt-1">{stat.label}</div>
              </div>
            ))}
          </div>
          <div className="px-6 pb-1 -mt-2 flex items-start gap-1.5 text-xs text-ink-faint dark:text-plate-ink-faint">
            <AlertTriangle size={13} className="flex-shrink-0 mt-0.5" />
            <span>Counts activity since usage tracking was added — earlier cases and clients aren't included.</span>
          </div>
          <div className="px-6 pb-5 flex items-start gap-1.5 text-xs text-ink-faint dark:text-plate-ink-faint">
            <AlertTriangle size={13} className="flex-shrink-0 mt-0.5" />
            <span>Estimated AI cost uses Google's published Gemini prices and covers eligibility checks only — token counts above are accurate.</span>
          </div>
          {/* AI usage (Edie guardrails E2): turns and tokens per AI feature, last 30 days. */}
          <div className="px-6 py-5 border-t border-ink/10 dark:border-plate-ink/15">
            <h3 className="text-xs font-bold text-ink dark:text-plate-ink">AI usage · last 30 days</h3>
            <p className="text-xs text-ink-faint dark:text-plate-ink-faint mt-0.5">
              {aiUsage && aiUsage !== 'error' && aiUsage.scope === 'firm'
                ? 'Everyone in your firm.'
                : 'Just you.'}
              {' '}Each AI feature has an hourly and a daily limit per person
              {profile?.storageMode === 'cloud' ? ', and your firm has a shared daily AI allowance.' : '.'}
            </p>
            {aiUsage === 'error' ? (
              <p className="text-xs text-ink-faint dark:text-plate-ink-faint mt-3">AI usage isn't available right now.</p>
            ) : (
              <table className="w-full mt-3 text-xs">
                <thead>
                  <tr className="text-left text-ink-faint dark:text-plate-ink-faint">
                    <th className="font-semibold py-1">Feature</th>
                    <th className="font-semibold py-1 text-right">Uses</th>
                    <th className="font-semibold py-1 text-right">Tokens</th>
                    <th className="font-semibold py-1 text-right">Limit reached</th>
                  </tr>
                </thead>
                <tbody>
                  {(aiUsage?.lines ?? summariseAiUsage([]).lines).map(line => (
                    <tr key={line.endpoint} className="border-t border-ink/5 dark:border-plate-ink/10 text-ink dark:text-plate-ink">
                      <td className="py-1.5">{line.label}</td>
                      <td className="py-1.5 text-right tabular-nums">{aiUsage === null ? '—' : line.turns.toLocaleString()}</td>
                      <td className="py-1.5 text-right tabular-nums">{aiUsage === null ? '—' : line.tokens.toLocaleString()}</td>
                      <td className="py-1.5 text-right tabular-nums">{aiUsage === null ? '—' : line.limitHits.toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {/* Edie guardrails E3: how often Edie declined off-topic messages, and how often its topic check couldn't run. */}
            {aiUsage && aiUsage !== 'error' && (() => {
              const edieLine = aiUsage.lines.find(l => l.endpoint === 'edie');
              if (!edieLine) return null;
              return (
                <p className="text-xs text-ink-faint dark:text-plate-ink-faint mt-2">
                  Edie declined {edieLine.scopeRefusals.toLocaleString()} off-topic message{edieLine.scopeRefusals === 1 ? '' : 's'}
                  {edieLine.scopeCheckFailures > 0
                    ? `. Its topic check was unavailable for ${edieLine.scopeCheckFailures.toLocaleString()} message${edieLine.scopeCheckFailures === 1 ? '' : 's'}, which got a short answer or were declined.`
                    : '.'}
                  {' '}Several off-topic messages in an hour pause Edie for 15 minutes.
                </p>
              );
            })()}
          </div>
        </div>

        {/* Privacy section (docs/plans/privacy-notice.md, P.3) */}
        <div id="privacy" className="mt-6 scroll-mt-6 bg-paper-2 dark:bg-plate-card rounded-xl border border-ink/15 dark:border-plate-ink/20 shadow-sm overflow-hidden">
          <div className="px-6 py-4 border-b border-ink/10 dark:border-plate-ink/15 flex items-center gap-3">
            <div className="w-8 h-8 rounded-xl bg-edamame/10 dark:bg-edamame/15 text-edamame-600 dark:text-edamame-400 flex items-center justify-center">
              <ShieldCheck size={16} />
            </div>
            <div>
              <h2 className="text-sm font-bold text-ink dark:text-plate-ink">Privacy</h2>
              <p className="text-xs text-ink-faint dark:text-plate-ink-faint">What Edamame records about how you use the app.</p>
            </div>
          </div>
          <div className="p-6">
            <div className="flex items-start justify-between gap-6">
              <div className="min-w-0">
                <p id="share-usage-label" className="text-[13.5px] font-semibold text-ink dark:text-plate-ink">Share usage counts</p>
                <p id="share-usage-help" className="mt-1 max-w-[60ch] text-xs leading-relaxed text-ink-soft dark:text-plate-ink-soft">
                  Counts like &ldquo;opened a case&rdquo; or &ldquo;opened Templates&rdquo;, never client details. Turning this off doesn&rsquo;t stop AI feature use being recorded, because AI limits and billing depend on it.
                </p>
                {!trackingBuildEnabled && (
                  <p className="mt-1 text-xs text-ink-faint dark:text-plate-ink-faint">Usage counts aren&rsquo;t being collected at the moment.</p>
                )}
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={!trackingOptOut}
                aria-labelledby="share-usage-label"
                aria-describedby="share-usage-help"
                disabled={privacySaving || !profile}
                onClick={toggleUsageSharing}
                className={`relative mt-0.5 inline-flex h-6 w-11 flex-shrink-0 items-center rounded-full transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-edamame-700 disabled:opacity-60 ${
                  !trackingOptOut ? 'bg-edamame-600' : 'bg-ink/25 dark:bg-plate-ink/30'
                }`}
              >
                <span className="sr-only">{!trackingOptOut ? 'On' : 'Off'}</span>
                <span
                  aria-hidden="true"
                  className={`inline-block h-5 w-5 rounded-full bg-white shadow-sm transition-transform ${!trackingOptOut ? 'translate-x-[22px]' : 'translate-x-0.5'}`}
                />
              </button>
            </div>
            {privacyError && <p role="alert" className="mt-3 text-xs text-red-700 dark:text-red-400">{privacyError}</p>}

            <details className="group mt-5 rounded-lg border border-ink/10 dark:border-plate-ink/15">
              <summary className="cursor-pointer select-none px-4 py-2.5 text-xs font-semibold text-ink dark:text-plate-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-edamame-700">
                Everything that&rsquo;s recorded
              </summary>
              <div className="px-4 pb-4">
                <p className="mb-2 text-xs text-ink-soft dark:text-plate-ink-soft">
                  Each record also notes who did it, your firm (Cloud Storage), your storage mode, and when.
                </p>
                <RecordedEventsTable compact />
              </div>
            </details>

            <p className="mt-4 text-xs text-ink-soft dark:text-plate-ink-soft">
              <Link to="/privacy" className="font-semibold text-edamame-700 underline-offset-2 hover:underline dark:text-edamame-400">Read the privacy policy</Link>
              {PRIVACY_POLICY_IS_DRAFT ? ' (draft, under review).' : '.'}
            </p>
          </div>
        </div>

        {/* Account section */}
        <div className="mt-6 bg-paper-2 dark:bg-plate-card rounded-xl border border-ink/15 dark:border-plate-ink/20 shadow-sm overflow-hidden">
          <div className="p-6">
            <div className="text-[9.5px] font-bold uppercase tracking-[0.11em] text-ink-faint dark:text-plate-ink-faint mb-3">
              Account
            </div>
            <div className="flex items-center gap-3">
              <div className="w-[38px] h-[38px] rounded-full bg-edamame-500 text-white text-[13px] font-extrabold flex items-center justify-center flex-shrink-0">
                {initialsOf(user?.user_metadata?.full_name || user?.email || '?')}
              </div>
              <div className="min-w-0">
                <div className="text-[13.5px] font-bold text-ink dark:text-plate-ink truncate">
                  {user?.user_metadata?.full_name || 'Your account'}
                </div>
                <div className="text-xs text-ink-faint dark:text-plate-ink-faint truncate">{user?.email}</div>
              </div>
            </div>
            <div className="flex items-center justify-between mt-[18px] pt-4 border-t border-ink/10 dark:border-plate-ink/15">
              <span className="text-[12.5px] text-ink-soft dark:text-plate-ink-soft">Sign out of your Edamame account on this device.</span>
              <button
                onClick={handleSignOut}
                className="btn-press flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-red-200 dark:border-red-900/40 bg-red-50 hover:bg-red-100 text-red-600 dark:bg-red-950/30 dark:hover:bg-red-950/60 dark:text-red-400 font-bold text-xs transition-all flex-shrink-0"
              >
                <LogOut size={14} strokeWidth={1.8} />
                Log out
              </button>
            </div>
            <div className="flex items-center justify-between gap-3 mt-3 text-[12.5px] text-ink-soft dark:text-plate-ink-soft">
              <span role={signOutAll === 'failed' ? 'alert' : undefined}>
                {signOutAll === 'confirm' ? 'Sign out on every device, including this one?'
                  : signOutAll === 'failed' ? "Couldn't sign out your other devices. Check your connection and try again."
                  : 'Lost a device, or used a shared computer?'}
              </span>
              <span className="flex gap-3 flex-shrink-0">
                {signOutAll === 'confirm' && (
                  <button type="button" onClick={() => setSignOutAll('idle')} className="focus-ring rounded font-semibold hover:underline">Cancel</button>
                )}
                <button
                  type="button"
                  onClick={() => (signOutAll === 'confirm' ? void handleSignOutEverywhere() : setSignOutAll('confirm'))}
                  className="focus-ring rounded font-semibold text-red-600 dark:text-red-400 hover:underline"
                >
                  {signOutAll === 'confirm' ? 'Sign out everywhere' : 'Sign out of all devices'}
                </button>
              </span>
            </div>
            {isSupabaseConfigured && <TwoStepSettings />}
          </div>
        </div>

        {/* App info */}
        <div className="mt-6 px-2">
          <p className="text-xs text-ink-faint dark:text-plate-ink-faint text-center">
            Edamame Legal Flow · Built for AU/NZ Immigration Practitioners ·{' '}
            <Link to="/" className="text-edamame-600 dark:text-edamame-400 hover:underline">
              View marketing site →
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
};
