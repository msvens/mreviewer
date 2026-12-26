export { buildAgentEnv } from './agent/env.ts';
export {
	buildClaudeArgs,
	DEFAULT_TOOLS,
	type LaunchOptions,
	launchAgent,
	type RunOutcome
} from './agent/launch.ts';
export {
	assemblePersona,
	conventionsFile,
	loadPersonaParts,
	type PersonaPart
} from './agent/persona.ts';
export {
	ALLOWED_DOMAINS,
	type AgentPermissions,
	type AgentSettings,
	buildAgentSettings,
	loadAgentPermissions,
	SECRET_FILE_PATTERNS,
	SECRET_READ_PATHS
} from './agent/settings.ts';
export {
	type PermissionDenial,
	type RunInit,
	type RunResult,
	StreamCollector
} from './agent/stream.ts';
export { readToken, TOKEN_SERVICE, TokenNotFoundError } from './agent/token.ts';
export {
	type ExecRequest,
	type ExecResult,
	type Executor,
	hostExecutor,
	type SandboxPolicy
} from './checks/exec.ts';
export {
	type ChecksSummary,
	checksGate,
	describeChecks,
	type GateDecision,
	runChecks,
	type StepResult,
	type StepStatus
} from './checks/run.ts';
export { type SandboxExecutor, srtExecutor } from './checks/sandbox.ts';
export {
	type CheckSpec,
	detectToolchain,
	type Toolchain,
	TOOLCHAINS,
	toolchainById
} from './checks/toolchains/index.ts';
export {
	type GatherOptions,
	type GatherResult,
	gather,
	gatherBootstrap,
	type RepoHistorySummary,
	windowStart
} from './bootstrap/gather.ts';
export {
	FIX_WINDOW_DAYS,
	type FixCommit,
	fixCommits,
	type FollowedPr,
	fixKind,
	type MergedPr,
	parseLog,
	prFromSubject
} from './bootstrap/history.ts';
export {
	detectStack,
	findGitRepos,
	historyRef,
	inventoryRepo,
	isYourEmail,
	parseGitHubRemote,
	type RepoInventory,
	type StackInfo
} from './bootstrap/inventory.ts';
export {
	BootstrapError,
	type BootstrapOptions,
	type BootstrapResult,
	buildBootstrapPrompt,
	ownedStacks,
	runBootstrap
} from './bootstrap/run.ts';
export { AGENT_DIR, ENGINE_ROOT } from './engine.ts';
export {
	approveProposal,
	collectProposal,
	type FileDiff,
	listProposals,
	loadProposal,
	mergeRepos,
	parseProposedRepos,
	type Proposal,
	ProposalError,
	type ProposalFile,
	proposalDir,
	rejectProposal,
	showProposal
} from './proposals.ts';
export {
	DEFAULT_HOME_DIRNAME,
	HOME_ENV,
	type InstancePaths,
	instancePaths,
	resolveHome
} from './home.ts';
export {
	type Config,
	ConfigError,
	DEFAULT_MODEL,
	findRepo,
	loadConfig,
	parseConfig,
	isTrustedAuthor,
	projectsRoot,
	type ProposedRepo,
	proposedRepoSchema,
	type PostMode,
	postMode,
	type RepoConfig,
	type ResolvedRepo
} from './config.ts';
export {
	type GitHub,
	type GitHubHistory,
	ghGitHub,
	type GitHubPoll,
	looksAutomated,
	type OpenPr,
	parseTokenExpiry,
	toOpenPrs,
	MAX_REVIEWED_PRS,
	type RepoRef,
	type ReviewActivity,
	toPrComments,
	toReviewComments,
	toReviews,
	type PostedReview,
	type PrFileDiff,
	type ReviewComment,
	type ReviewPayload,
	type IssueDetails,
	type IssueRef,
	type PrDetails,
	toPrDetails
} from './github.ts';
export { type GitHubContext, writeGitHubContext } from './prefetch.ts';
export { setRepoPaused } from './config-edit.ts';
export {
	acquireRunLock,
	LockBusyError,
	type LockHolder,
	processAlive,
	runLockHolder
} from './lock.ts';
export {
	currentRun,
	isRunId,
	readRun,
	type RunEvent,
	type RunLaunch,
	type RunState,
	type RunView,
	runIdTime,
	startReview,
	stopRun,
	summarizeEvent
} from './runs.ts';
export {
	buildLaunchAgent,
	CLI_MAIN,
	type InstallResult,
	installScheduler,
	jobPath,
	LAUNCHD_LABEL,
	type LaunchAgentSpec,
	plistPrograms,
	SchedulerError,
	type SchedulerOptions,
	type SchedulerStatus,
	schedulerStatus,
	uninstallScheduler
} from './scheduler/launchd.ts';
export {
	installUiService,
	UI_LABEL,
	UI_PORT,
	type UiServiceOptions,
	type UiServiceStatus,
	uiServiceStatus,
	uninstallUiService
} from './scheduler/ui-service.ts';
export { rotateUiToken, uiToken, uiTokenFile } from './ui-token.ts';
export { macosNotifier, type Notifier, notifierFor, silentNotifier } from './notify.ts';
export {
	inQuietHours,
	MAX_ATTEMPTS,
	type PollOptions,
	type PollResult,
	pollOnce,
	type RepoPoll,
	type ReviewAttempt,
	usageLimit
} from './poll/poll.ts';
export {
	type PollState,
	type QueueItem,
	readPollState,
	readQueue,
	readReviewed,
	recordReviewed,
	type Reviewed,
	type ReviewedEntry,
	type ReviewedStatus
} from './poll/state.ts';
export { newRunId } from './run-id.ts';
export { formatPrRef, type PrRef, PrRefError, parsePrRef, repoName } from './pr-ref.ts';
export { type BodyOnly, type BuiltReview, buildReview, diffLines } from './post/build.ts';
export { type Draft, DraftError, type Finding, type Location, parseDraft } from './post/draft.ts';
export {
	PostError,
	type PostOptions,
	type PostOutcome,
	type PostRecord,
	type PreparedPost,
	postDraft,
	preparePost,
	resolveDraft,
	sendPost
} from './post/post.ts';
export {
	buildReviewPrompt,
	type PostStatus,
	type ReviewOptions,
	type ReviewResult,
	reviewPr
} from './review.ts';
export {
	HeadMovedError,
	type PrWorktree,
	preparePrWorktree,
	removePrWorktree
} from './worktree.ts';
export { listConflicts, resolveConflict } from './conflicts.ts';
export {
	applyDecision,
	carryDecisions,
	type Conflict,
	ConflictError,
	type Decision,
	parseConflicts
} from './conventions-md.ts';
