'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import type { User } from 'firebase/auth';
import {
  ArrowLeft, ArrowRight, BookOpen, CalendarDays, Check, CheckCircle2, ChevronDown, Clock3,
  Cloud, FileText, Folder, GraduationCap, Home, Link2, ListTodo, LoaderCircle, FolderCheck, ScanSearch,
  Pause, Play, RotateCcw, Square, Timer, X, Sparkles, Sun, Moon, Target, AlertTriangle, BarChart3, LogOut, PanelLeftClose, PanelLeftOpen, Pencil, Search, Settings
} from 'lucide-react';
import { api, ApiRequestError, pdfBlob } from '@/lib/api';
import {
  applyDesktopTitleBar, desktopBuild, desktopLibraryId, enterDesktopFocusFullscreen, moveDesktopWorkspace, relinkDesktopPdf,
  switchDesktopWorkspace, type DesktopDestination, type DesktopSetup, type DesktopWorkspace,
} from '@/lib/desktop';
import { useDesktopSources } from '@/components/desktop-sources';
import { DesktopLibrary } from '@/components/desktop-library';
import { DesktopSettings, DesktopWelcome } from '@/components/desktop-settings';
import { ResourceAssignmentFields, ResourceLibrary, ResourcesView, resourceKindLabels } from '@/components/resources-view';
import { formatLocalClock, formatLocalDate } from '@/lib/clock';
import { applyMutation, bulkMutationRows, resourceRemovalRows, resourceDetachRows, preserveWorkspaceChanges, type MutationHint } from '@/lib/snapshot-cache';
import { createSnapshotCoordinator, describeSnapshotFailure, fetchSnapshotWithRetry, type SnapshotLoadProblem } from '@/lib/snapshot-loading';
import { Badge, Card, FormRow, SectionTitle, WorkspaceMetric } from '@/components/common';
import { PdfOpeningOverlay } from '@/components/pdf-opening-overlay';
import { PdfFilePicker } from '@/components/pdf-file-picker';
import type { PdfChoice } from '@/lib/pdf-library';
import { createPdfRequestGate, createPdfSessionCache } from '@/lib/pdf-preview';
import { applyPdfMark, maxPdfPage, maxPdfTabBytes, maxPdfTabs, normalizePdfZoom, placePdf, readLocalPdf, readPdfZoom, removePdf, savePdfZoom, selectPdf, setPdfSplit, writeLocalPdf, type PdfMarkChange, type PdfSession, type StudyPdf } from '@/lib/pdf-study';
import type { PdfPageMark } from '@/lib/types';
import { ProfileName } from '@/components/profile-name';
import { AulenoMark } from '@/components/auleno-mark';
import { WebEntry } from '@/components/auleno-entry';
import { AulenoIllustration, AulenoStartup, EnvironmentArtwork, WorkspaceEnvironment } from '@/components/auleno-art';
import { RecoveryNotice, WorkspaceRecovery } from '@/components/workspace-recovery';
import { aulenoBrand } from '@/lib/brand';
import { upcomingExams, examCountdown } from '@/lib/exam-prep';
import { CoursePlanner } from '@/components/course-planner';
import { ProgressTrack, ProgressValue } from '@/components/progress-motion';
import { visibleCourseDoneCount } from '@/lib/progress-presentation';
import { FocusElapsed, FocusDial, FocusFace } from '@/components/focus-elapsed';
import { FocusReviewDialog } from '@/components/focus-review-dialog';
import { formatFocusDuration, shortHomeFocusDuration } from '@/lib/focus-display';
import { driveLinksByFile, filterIndexedPdfs, type IndexedPdfFilter } from '@/lib/resource-view';
import {
  previewPause, previewResume, recoverFocusClock, startFocusClock, pauseFocusClock,
  resumeFocusClock, focusClockSeconds, formatFocusDialTime, rekeyFocusClock, type FocusClockAnchor,
} from '@/lib/focus-timing';
import { TasksPlanner } from '@/components/tasks-planner';
import { IllustratedEmptyState } from '@/components/illustrated-empty-state';
import { CourseActionsMenu } from '@/components/course-actions-menu';
import { FeedbackToasts, useFeedbackToasts, type FeedbackMessage } from '@/components/feedback-toasts';
import { visibleFeedback } from '@/lib/feedback-queue';
import { COMPLETION_HOLD_MS, COMPLETION_EXIT_MS, presentCompletingItems, type CompletionPhase } from '@/lib/task-completion-presentation';
import { isActionable, isOverdue, todayPriorities, upcomingDeadlines, summarizeWork, focusTasksForContext, focusTaskLabel } from '@/lib/task-view';
import { bulkPdfLimit, selectListedPdfs } from '@/lib/bulk-resources';
import { fileSuggestion } from '@/lib/filename-matching';
import { ActivityIcon } from '@/components/activity-icon';
import { activityReference, activityStatus, activityStatusLabel, shortStudyDate } from '@/lib/activity-display';
import {activityResources,availableExamPapers,isExamResource,resourcePdfId} from '@/lib/resource-links';
import {BulkResourceLinker} from '@/components/bulk-resource-linker';
import { todayStudyCourses, completedHomePriorities, nextSevenDays, nextDeadlineDays, agendaForDate } from '@/lib/home-view';
import { firebaseAuth, onAuthStateChanged, signIn, signOutUser, useFirebase } from '@/lib/auth';
import { type DriveEntry, type DriveList, type FocusMode, type FocusSession, type Item,
  type Resource, type Snapshot, type Tab, type DriveIndexed, type DriveSource, type DriveIndexResponse, type DriveScanResponse,
  formatDate, localToday } from '@/lib/types';

type DriveStatus = { connected: boolean; configured: boolean };
type DriveRead = 'status' | 'index' | 'folder';
type ReadState = 'idle' | 'loading' | 'ready' | 'error';
const empty: Snapshot = {courses:[], weeks:[], items:[], resources:[], sessions:[], semesters:[]};
type PdfOpenContext = { weekNumber?: number; beside?: string; activity?: Item };
type PdfOpening = {requestId:number;fileId:string;title:string;resourceId?:string;page:number;context:PdfOpenContext;status:'loading'|'error';message?:string;canRelink?:boolean;offline?:boolean;progress?:number};
type OpenPdf = StudyPdf & {
  Workspace:typeof import('@/components/pdf-workspace').PdfWorkspace;
};
const emptyPdfSession: PdfSession<OpenPdf> = {tabs:[],active:null,split:null,splitFirst:null,splitPercent:50,minimized:false};
const PDF_FETCH_TIMEOUT_MS = 120_000;
const pageNames: Record<Tab,string> = {today:'Home', courses:'Study', tasks:'Tasks', calendar:'Calendar', focus:'Focus', library:'Resources', settings:'Settings'};
const tabs: {id:Tab; label:string; icon:typeof Home}[] = [
  {id:'today',label:'Home',icon:Home},{id:'courses',label:'Study',icon:BookOpen},
  {id:'tasks',label:'Tasks',icon:ListTodo},{id:'calendar',label:'Calendar',icon:CalendarDays},
  {id:'focus',label:'Focus',icon:Timer},
  {id:'library',label:'Resources',icon:Folder},
  ...(desktopBuild?[{id:'settings' as const,label:'Settings',icon:Settings}]:[]),
];
export default function Page() {
  const [user,setUser] = useState<User|null>(null);
  const [authReady,setAuthReady] = useState(!useFirebase);
  const [online,setOnline] = useState(true);
  const [focusMotion,setFocusMotion] = useState(true);
  const [reducedFocusMotion,setReducedFocusMotion] = useState(false);
  const [focusImmersive,setFocusImmersive] = useState(false);
  const immersiveButton=useRef<HTMLButtonElement>(null);
  const immersiveExit=useRef<HTMLButtonElement>(null);
  const immersiveWasOpen=useRef(false);
  const fullscreenTransition=useRef(Promise.resolve());
  useEffect(()=>{
    const preference=window.matchMedia('(prefers-reduced-motion: reduce)');
    const update=()=>setReducedFocusMotion(preference.matches);
    update();
    preference.addEventListener('change',update);
    return ()=>preference.removeEventListener('change',update);
  },[]);
  useEffect(()=>{
    if(desktopBuild)return;
    const update=()=>setOnline(navigator.onLine);
    update();
    window.addEventListener('online',update);
    window.addEventListener('offline',update);
    return ()=>{
      window.removeEventListener('online',update);
      window.removeEventListener('offline',update);
    };
  },[]);
  const [tab,setTab] = useState<Tab>('today');
  const [activeTheme,setTheme] = useState<'light'|'dark'|null>(null);
  const theme = activeTheme ?? 'dark';
  const [sidebarCollapsed,setSidebarCollapsed] = useState(false);
  const [sidebarWidth,setSidebarWidth] = useState<number|null>(null);
  const [sidebarResizing,setSidebarResizing] = useState(false);
  const sidebarDragRef = useRef<{pointerId:number;startX:number;startWidth:number}|null>(null);
  const [data,setData] = useState<Snapshot>(empty);
  const [loading,setLoading] = useState(true);
  const [snapshotReady,setSnapshotReady] = useState(false);
  const [refreshing,setRefreshing] = useState(false);
  const [snapshotIssue,setSnapshotIssue] = useState<SnapshotLoadProblem|null>(null);
  const workspaceContent = useRef<HTMLElement>(null);
  const [desktopSetup,setDesktopSetup] = useState<DesktopSetup|null>(null);
  const [desktopDestination,setDesktopDestination] = useState<DesktopDestination|null>(null);
  const [desktopUploading,setDesktopUploading] = useState(false);
  const [desktopChanging,setDesktopChanging] = useState(false);
  const desktopSources=useDesktopSources(Boolean(desktopBuild && desktopSetup?.initialized && (desktopSetup.workspace==='personal'||desktopSetup.beta) && !desktopChanging), Boolean(desktopSetup?.drive_available));
  const desktopChangeRef=useRef(false);
  const [relinking,setRelinking] = useState(false);
  const loadedUserRef=useRef<string|null>(null);
  const [snapshotCoordinator]=useState(createSnapshotCoordinator);
  const [busy,setBusy] = useState(false);
  const mutationBusyRef = useRef(false);
  const resourceRemovalBusyRef = useRef(false);
  const { messages: feedbackMessages, notify, dismiss: dismissFeedback, clearAll: clearFeedback } = useFeedbackToasts();
  const [focusBusy,setFocusBusy] = useState(false);
  const [focusPreview,setFocusPreview] = useState<FocusSession|null>(null);
  const [focusClock,setFocusClock] = useState<FocusClockAnchor|null>(null);
  const focusBusyRef = useRef(false);
  const focusRevisionRef = useRef(0);
  const [pendingItems,setPendingItems] = useState<Set<string>>(()=>new Set());
  const pendingItemsRef=useRef<Set<string>>(new Set());
  // Presentation-only completion states. Firebase writes still start immediately;
  // active lists keep a successfully completed row until its animation can be seen.
  const [completionPhases,setCompletionPhases] = useState<Record<string,CompletionPhase>>({});
  const completionTimersRef = useRef(new Map<string,{
    minimumElapsed:boolean; saved:boolean; leaving:boolean;
    holdTimer:number; exitTimer?:number;
  }>());
  const clearCompletion = (id:string) => {
    const record=completionTimersRef.current.get(id);
    if(record){window.clearTimeout(record.holdTimer);if(record.exitTimer!==undefined)window.clearTimeout(record.exitTimer);}
    completionTimersRef.current.delete(id);
    setCompletionPhases(previous=>{
      if(!(id in previous))return previous;
      const next={...previous};delete next[id];return next;
    });
  };
  const beginCompletionExit = (id:string) => {
    const record=completionTimersRef.current.get(id);
    if(!record||record.leaving)return;
    record.leaving=true;
    setCompletionPhases(previous=>({...previous,[id]:'leaving'}));
    record.exitTimer=window.setTimeout(()=>clearCompletion(id),COMPLETION_EXIT_MS);
  };
  const startCompletion = (id:string) => {
    if(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)return;
    clearCompletion(id);
    const record={minimumElapsed:false,saved:false,leaving:false,holdTimer:0,exitTimer:undefined as number|undefined};
    completionTimersRef.current.set(id,record);
    setCompletionPhases(previous=>({...previous,[id]:'holding'}));
    record.holdTimer=window.setTimeout(()=>{
      record.minimumElapsed=true;
      if(record.saved)beginCompletionExit(id);
    },COMPLETION_HOLD_MS);
  };
  const completionSaved = (id:string) => {
    const record=completionTimersRef.current.get(id);
    if(!record)return;
    record.saved=true;
    if(record.minimumElapsed)beginCompletionExit(id);
  };
  useEffect(()=>()=>{
    for(const record of completionTimersRef.current.values()){
      window.clearTimeout(record.holdTimer);
      if(record.exitTimer!==undefined)window.clearTimeout(record.exitTimer);
    }
    completionTimersRef.current.clear();
  },[]);
  const completingIds=useMemo(()=>new Set(Object.keys(completionPhases)),[completionPhases]);
  const exitingIds=useMemo(()=>new Set(Object.keys(completionPhases).filter(id=>completionPhases[id]==='leaving')),[completionPhases]);
  const lastLoadedAtRef=useRef(0);
  const [error,setError] = useState('');
  const [courseId,setCourseId] = useState('');
  const [weekNumber,setWeekNumber] = useState(1);
  const [now,setNow] = useState(Math.floor(Date.now()/1000));
  const [clockReady,setClockReady] = useState(false);
  const [pdfSession,setPdfSession] = useState(emptyPdfSession);
  const [pdfPickerOpen,setPdfPickerOpen] = useState(false);
  const pdfSessionRef = useRef(pdfSession);
  const updatePdfSession = useCallback((change: (state: PdfSession<OpenPdf>) => PdfSession<OpenPdf>) => {
    const next = change(pdfSessionRef.current);
    pdfSessionRef.current = next;
    setPdfSession(next);
  }, []);
  const pdf = pdfSession.tabs.find(document=>document.key===pdfSession.active);
  const pdfOwnerVersion = useRef(0);
  const [pdfOpening,setPdfOpening] = useState<PdfOpening|null>(null);
  const pdfOpeningTrigger = useRef<HTMLElement|null>(null);
  const pdfRequestGateRef = useRef(createPdfRequestGate());
  const [pdfCache] = useState(createPdfSessionCache);
  const pdfPendingRequestRef = useRef<string|null>(null);
  const pdfBookmarkTimerRef=useRef<ReturnType<typeof setTimeout>|null>(null);
  const pdfBookmarkPendingRef=useRef(new Map<string,number>());
  const pdfBookmarkInFlightRef=useRef(new Map<string,object>());
  const pdfBookmarkWriteRef=useRef<Promise<void>>(Promise.resolve());

  const [taskForm,setTaskForm] = useState(false);
  const [priorityFilter,setPriorityFilter] = useState<'all'|'course'|'personal'>('all');
  const courseScrollerRef = useRef<HTMLDivElement | null>(null);
  const [courseScrollIndex, setCourseScrollIndex] = useState(0);
  const [visibleCourseCards, setVisibleCourseCards] = useState(3);
  const [courseOverflow, setCourseOverflow] = useState(false);
  const [canScrollNextCourse, setCanScrollNextCourse] = useState(false);
  const [quickFocusOpen,setQuickFocusOpen] = useState(false);
  const [quickFocusMode,setQuickFocusMode] = useState<'25'|'50'|'90'|'free'>('25');
  const [quickFocusCourse,setQuickFocusCourse] = useState('');
  const [quickFocusItem,setQuickFocusItem] = useState('');
  const quickFocusRef = useRef<HTMLDivElement|null>(null);
  const [calendarJump,setCalendarJump] = useState<{date:string;token:number}|null>(null);
  const [homeSelectedDate,setHomeSelectedDate] = useState<string|null>(null);
  const [courseLandingItem,setCourseLandingItem] = useState<{id:string;weekNumber:number|null}|null>(null);
  const [taskJump,setTaskJump] = useState<{id:string;token:number}|null>(null);
  const [courseSectionJump,setCourseSectionJump] = useState<{courseId:string;section:'course-library'|'tasks'|'exam';token:number}|null>(null);
  const [taskLandingMode,setTaskLandingMode] = useState<'today'|'upcoming'|'completed'>('today');
  const [focusCourse,setFocusCourse] = useState('');
  const [focusItem,setFocusItem] = useState('');
  const [focusMode,setFocusMode] = useState<'25'|'50'|'90'|'free'>('50');
  const [practiceMode,setPracticeMode] = useState<FocusMode|null>(null);
  const preparedFocusMode=practiceMode??focusMode;
  const [finishReview,setFinishReview] = useState(false);
  const [finishSeconds,setFinishSeconds] = useState('0');
  const [reviewLimit,setReviewLimit] = useState(0);
  const [readerFocusMessage,setReaderFocusMessage]=useState('');
  useEffect(()=>{setReaderFocusMessage('');},[pdf?.key]);
  const [focusReviewIssue,setFocusReviewIssue] = useState('');
  const [weeklyGoal,setWeeklyGoal] = useState(20);
  const [editingFocusGoal,setEditingFocusGoal] = useState(false);
  useEffect(()=>{
    if(!quickFocusOpen)return;
    const onKey=(event:KeyboardEvent)=>{if(event.key==='Escape')setQuickFocusOpen(false);};
    const onOutside=(event:PointerEvent)=>{
      if(quickFocusRef.current&&!quickFocusRef.current.contains(event.target as Node))setQuickFocusOpen(false);
    };
    document.addEventListener('keydown',onKey);
    document.addEventListener('pointerdown',onOutside);
    return ()=>{document.removeEventListener('keydown',onKey);document.removeEventListener('pointerdown',onOutside);};
  },[quickFocusOpen]);

  const [drive,setDrive] = useState<DriveStatus>({connected:false,configured:false});
  const [driveStatusState,setDriveStatusState] = useState<ReadState>('idle');
  const [driveFiles,setDriveFiles] = useState<DriveEntry[]>([]);
  const [folderPath,setFolderPath] = useState<{id:string;name:string}[]>([{id:'root',name:'My Drive'}]);
  const [driveNext,setDriveNext] = useState<string|null>(null);
  const [driveBusy,setDriveBusy] = useState(false);
  const [driveFolderLoaded,setDriveFolderLoaded] = useState<string|null>(null);
  const [driveFolderError,setDriveFolderError] = useState('');
  const [sourceFolder,setSourceFolder] = useState<DriveSource|null>(null);
  const [indexedFiles,setIndexedFiles] = useState<DriveIndexed[]>([]);
  const [driveIndexState,setDriveIndexState] = useState<ReadState>('idle');
  const discoverySearch = useRef<HTMLInputElement>(null);
  const driveSourceAction = useRef<HTMLButtonElement>(null);
  const driveFolderHeading = useRef<HTMLElement>(null);
  const driveReads = useRef<Partial<Record<DriveRead, AbortController>>>({});
  const driveGeneration = useRef(0);
  const [scanBusy,setScanBusy] = useState(false);
  const scanBusyRef = useRef(false);
  const [indexFilter,setIndexFilter] = useState<IndexedPdfFilter>('unlinked');
  const [resourceCourseFilter,setResourceCourseFilter] = useState('');
  const [indexSearch,setIndexSearch] = useState('');
  const [selectedPdfId,setSelectedPdfId] = useState<string|null>(null);
  const linkIntentRef=useRef<{courseId:string;week:number;scope:'course'|'week';kind:Resource['kind'];paperId?:string}|null>(null);
  const linkPanelRef=useRef<HTMLDivElement|null>(null);
  const [foldersExpanded,setFoldersExpanded] = useState(false);
  const [visibleCount,setVisibleCount] = useState(30);
  const [linkCourse,setLinkCourse] = useState('');
  const [linkWeek,setLinkWeek] = useState(1);
  const [linkScope,setLinkScope] = useState<'course'|'week'>('week');
  const [linkKind,setLinkKind] = useState<Resource['kind']>('handwritten');
  const [linkItem,setLinkItem] = useState('');
  const [linkPaper,setLinkPaper]=useState('');
  const [bulkMode,setBulkMode]=useState(false);
  const [bulkFiles,setBulkFiles]=useState<(DriveEntry|DriveIndexed)[]>([]);
  const [bulkReview,setBulkReview]=useState(false);
  const toggleBulkFile=(file:DriveEntry|DriveIndexed)=>setBulkFiles(prev=>prev.some(f=>f.id===file.id)?prev.filter(f=>f.id!==file.id):selectListedPdfs(prev,[file]));
  const clearBulk=()=>{setBulkFiles([]);setBulkReview(false);setBulkMode(false);};
  const selectBulkVisible=(files:(DriveEntry|DriveIndexed)[])=>setBulkFiles(prev=>selectListedPdfs(prev,files));
  const [linkingFileId,setLinkingFileId] = useState<string|null>(null);

  const cancelDriveReads=useCallback(()=>{
    driveGeneration.current++;
    for(const controller of Object.values(driveReads.current))controller.abort();
    driveReads.current={};
  },[]);
  const resetDriveDiscovery=useCallback((configured=false)=>{
    cancelDriveReads();
    setDrive({connected:false,configured});
    setDriveStatusState(configured?'ready':'idle');
    setSourceFolder(null);setIndexedFiles([]);setDriveIndexState('idle');
    setDriveFiles([]);setDriveNext(null);setDriveFolderLoaded(null);setDriveFolderError('');setDriveBusy(false);
    setFolderPath([{id:'root',name:'My Drive'}]);setFoldersExpanded(false);
    setSelectedPdfId(null);setBulkFiles([]);setBulkReview(false);setBulkMode(false);setLinkPaper('');setIndexSearch('');setIndexFilter('unlinked');setVisibleCount(30);
    setLinkCourse('');setLinkWeek(1);setLinkScope('week');setLinkKind('handwritten');setLinkItem('');
    setLinkingFileId(null);linkIntentRef.current=null;
    scanBusyRef.current=false;setScanBusy(false);
  },[cancelDriveReads]);
  useEffect(()=>cancelDriveReads,[cancelDriveReads]);

  useEffect(()=>{
    if (!firebaseAuth) return;
    return onAuthStateChanged(firebaseAuth, u=>{
      pendingItemsRef.current.clear();setPendingItems(new Set());
      for(const record of completionTimersRef.current.values()){
        window.clearTimeout(record.holdTimer);
        if(record.exitTimer!==undefined)window.clearTimeout(record.exitTimer);
      }
      completionTimersRef.current.clear();setCompletionPhases({});
      focusBusyRef.current=false;focusRevisionRef.current++;setFocusBusy(false);setFocusPreview(null);setFocusClock(null);
      setFinishReview(false);setQuickFocusOpen(false);
      setPracticeMode(null);
      // A previous account's pending PDF must never appear after an auth switch.
      pdfRequestGateRef.current.cancel();pdfPendingRequestRef.current=null;
      pdfCache.clear();resetDriveDiscovery();
      if(pdfBookmarkTimerRef.current){clearTimeout(pdfBookmarkTimerRef.current);pdfBookmarkTimerRef.current=null;}
      pdfOwnerVersion.current++;
      pdfBookmarkPendingRef.current.clear();
      pdfBookmarkInFlightRef.current.clear();
      for (const document of pdfSessionRef.current.tabs) URL.revokeObjectURL(document.url);
      updatePdfSession(()=>emptyPdfSession);setPdfOpening(null);setPdfPickerOpen(false);
      snapshotCoordinator.cancel();
      loadedUserRef.current=null;lastLoadedAtRef.current=0;
      setSnapshotReady(false);setRefreshing(false);
      clearFeedback();
      setUser(u);setAuthReady(true);
    });
  },[pdfCache,resetDriveDiscovery,snapshotCoordinator,updatePdfSession]);
  useEffect(()=>{
    // Render the clock only after hydration to avoid server/client time mismatches.
    setNow(Math.floor(Date.now()/1000));
    setClockReady(true);
    // FocusElapsed owns the second-level clock: do not rerender the full planner on every tick.
    const refresh = () => setNow(Math.floor(Date.now()/1000));
    const id=window.setInterval(refresh,30000);
    document.addEventListener('visibilitychange',refresh);
    return ()=>{clearInterval(id);document.removeEventListener('visibilitychange',refresh);};
  },[]);
  useEffect(()=>{
    let preference=document.documentElement.dataset.studyHubTheme;
    try {
      preference=window.localStorage.getItem('studyhub-theme') ?? preference;
      setFocusMotion(window.localStorage.getItem('studyhub-focus-motion') !== 'off');
    } catch { /* The default remains available without browser storage. */ }
    setTheme(preference==='light'?'light':'dark');
    if(desktopBuild&&sessionStorage.getItem('studyhub-after-workspace-move')){
      sessionStorage.removeItem('studyhub-after-workspace-move');
      setTab('settings');
    }
  },[]);
  const toggleTheme=()=>setTheme(previous=>{const next=previous==='light'?'dark':'light';window.localStorage.setItem('studyhub-theme',next);return next;});
  // Apply the active theme to the document too: iOS Safari can expose the root
  // canvas behind the app during overscroll and around the safe areas.
  useEffect(()=>{
    if (!activeTheme) return;
    document.documentElement.dataset.studyHubTheme=activeTheme;
    document.documentElement.style.colorScheme=activeTheme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content',aulenoBrand.themeColor[activeTheme]);
    if(desktopBuild)void applyDesktopTitleBar(activeTheme==='dark').catch(()=>{});
  },[activeTheme]);
  useEffect(()=>{
    try {
      setSidebarCollapsed(window.localStorage.getItem('studyhub-sidebar-collapsed')==='true');
      const saved=Number(window.localStorage.getItem('studyhub-sidebar-width'));
      if(Number.isFinite(saved)&&saved>=205&&saved<=340)setSidebarWidth(saved);
    }catch{ /* Browser storage may be disabled. Keep sensible defaults. */ }
  },[]);
  const clampSidebarWidth=(width:number)=>Math.max(205,Math.min(340,Math.round(width)));
  const toggleSidebar=()=>{
    const next=!sidebarCollapsed;
    setSidebarCollapsed(next);
    try{window.localStorage.setItem('studyhub-sidebar-collapsed',String(next));}catch{}
  };
  const saveSidebarWidth=(width:number|null)=>{
    setSidebarWidth(width);
    try{
      if(width===null)window.localStorage.removeItem('studyhub-sidebar-width');
      else window.localStorage.setItem('studyhub-sidebar-width',String(width));
    }catch{}
  };
  const onSidebarPointerDown=(event:ReactPointerEvent<HTMLDivElement>)=>{
    if(event.button!==0)return;
    const width=event.currentTarget.parentElement?.getBoundingClientRect().width??252;
    sidebarDragRef.current={pointerId:event.pointerId,startX:event.clientX,startWidth:width};
    event.currentTarget.setPointerCapture(event.pointerId);
    setSidebarResizing(true);
    event.preventDefault();
  };
  const onSidebarPointerMove=(event:ReactPointerEvent<HTMLDivElement>)=>{
    const drag=sidebarDragRef.current;
    if(drag&&drag.pointerId===event.pointerId)setSidebarWidth(clampSidebarWidth(drag.startWidth+event.clientX-drag.startX));
  };
  const onSidebarPointerEnd=(event:ReactPointerEvent<HTMLDivElement>)=>{
    const drag=sidebarDragRef.current;
    if(!drag||drag.pointerId!==event.pointerId)return;
    if(event.type==='pointerup')saveSidebarWidth(clampSidebarWidth(drag.startWidth+event.clientX-drag.startX));
    else saveSidebarWidth(clampSidebarWidth(drag.startWidth));
    sidebarDragRef.current=null;
    setSidebarResizing(false);
  };
  const onSidebarResizeKey=(event:ReactKeyboardEvent<HTMLDivElement>)=>{
    if(event.key==='Home'){event.preventDefault();saveSidebarWidth(null);return;}
    if(event.key!=='ArrowLeft'&&event.key!=='ArrowRight')return;
    event.preventDefault();
    const current=sidebarWidth??event.currentTarget.parentElement?.getBoundingClientRect().width??252;
    saveSidebarWidth(clampSidebarWidth(current+(event.key==='ArrowRight'?10:-10)));
  };
  useEffect(()=>{
    const stored=window.localStorage.getItem('studyhub-focus-goal');
    if (stored && Number(stored)>=1 && Number(stored)<=80) setWeeklyGoal(Number(stored));
  },[]);

  const load = useCallback(async(fresh=false):Promise<boolean>=>{
    // Do not finish the initial loading state while Firebase is still restoring
    // authentication: otherwise the error screen flashes before the first request.
    if (!authReady) return false;
    if (desktopChangeRef.current) return false;
    if (useFirebase && !user) {
      snapshotCoordinator.cancel();
      loadedUserRef.current=null;
      setData(empty);setSnapshotReady(false);setSnapshotIssue(null);setLoading(false);setRefreshing(false);
      return false;
    }
    const uid=user?.uid||'local';
    const localDay = new Date();
    localDay.setHours(0,0,0,0);
    localDay.setDate(localDay.getDate() - (localDay.getDay()+6)%7);
    const weekStart = Math.floor(localDay.getTime()/1000);
    return snapshotCoordinator.run(`${uid}:${weekStart}`,async (signal,changes)=>{
      const hadSnapshot=loadedUserRef.current===uid;
      const focusRevisionAtStart=focusRevisionRef.current;
      if (!hadSnapshot) {
        // Never show data from a previously signed-in account.
        setData(empty);setSnapshotReady(false);setSnapshotIssue(null);setLoading(true);setRefreshing(false);
      } else setRefreshing(true);
      try {
        if (desktopBuild && !hadSnapshot) {
          const setup = await api<DesktopSetup>('/api/desktop/setup',null,{timeoutMs:15000,signal});
          if (signal.aborted) return false;
          if (setup.api_version !== 2) throw new Error('Desktop components do not match. Reinstall the matching Auleno build.');
          setDesktopSetup(setup);
          if (!setup.initialized) return false;
        }
        const loaded=await fetchSnapshotWithRetry(
          ()=>api<Snapshot>(`/api/snapshot?compact=true&week_start=${weekStart}`,user,{timeoutMs:15000,signal}),
          undefined,signal,
        );
        if (signal.aborted) return false;
        const snap=desktopBuild?{...loaded,courses:loaded.courses.filter(course=>course.id!==desktopLibraryId)}:loaded;
        const retained={...changes};
        const pendingItems=new Set(pendingItemsRef.current);
        if(retained.resources!=='all')retained.resources=new Set([...(retained.resources??[]),...pdfBookmarkPendingRef.current.keys(),...pdfBookmarkInFlightRef.current.keys()]);
        const focusUnchanged=focusRevisionAtStart===focusRevisionRef.current&&!focusBusyRef.current;
        setData(previous=>{
          const next=preserveWorkspaceChanges(snap,previous,retained,pendingItems);
          // An older response must not roll back the timer or a just-saved total.
          return focusUnchanged?next:{...next,sessions:previous.sessions,focus_stats:previous.focus_stats};
        });
        lastLoadedAtRef.current=Date.now();
        loadedUserRef.current=uid;
        setSnapshotReady(true);
        setSnapshotIssue(null);
        if(!retained.courses){
          const firstActiveCourse=snap.courses.find(c=>!c.archived)?.id||'';
          setCourseId(previous=>{
            const preferred=previous||window.localStorage.getItem('studyhub-last-course')||'';
            return snap.courses.some(c=>c.id===preferred&&!c.archived)?preferred:firstActiveCourse;
          });
          setLinkCourse(previous=>snap.courses.some(c=>c.id===previous&&!c.archived)?previous:firstActiveCourse);
        }
        setError('');
        return true;
      } catch(e) {
        if (signal.aborted) return false;
        const issue=describeSnapshotFailure(e,desktopBuild);
        setSnapshotIssue(issue);
        if (!hadSnapshot) setError('');
        return false;
      } finally {
        if (!signal.aborted) {setLoading(false);setRefreshing(false);}
      }
    },fresh);
  },[authReady,user,snapshotCoordinator]);
  useEffect(()=>()=>snapshotCoordinator.cancel(),[snapshotCoordinator]);
  useEffect(()=>{void load();},[load]);
  // Refresh after returning to the tab so changes from another device become visible.
  useEffect(()=>{
    const refreshOnReturn=()=>{
      // Switching browser tabs repeatedly should not download six collections each time.
      if(document.visibilityState==='visible'&&!mutationBusyRef.current&&Date.now()-lastLoadedAtRef.current>=30*60*1000)void load();
    };
    document.addEventListener('visibilitychange',refreshOnReturn);
    return ()=>document.removeEventListener('visibilitychange',refreshOnReturn);
  },[load]);

  // Collection-scoped mutations remove an otherwise mandatory six-collection refresh.
  // Other operations keep the existing full refresh for compatibility.
  const act = async(fn:()=>Promise<unknown>, mutation?:MutationHint, feedback?:FeedbackMessage):Promise<boolean>=>{
    // An immediate ref guard prevents double submits before React commits busy=true.
    if (mutationBusyRef.current) return false;
    const removingResource=mutation?.collection==='resources'&&(mutation.removeWithLinks===true||mutation.detachLinks===true);
    if(removingResource&&pendingItemsRef.current.size){notify({kind:'warning',title:'Wait for activity saves',detail:'Try removing the resource once the activity updates finish.'});return false;}
    mutationBusyRef.current=true;
    resourceRemovalBusyRef.current=removingResource;
    setBusy(true);setError('');
    const uid=user?.uid||'local';
    const sameUser=()=>!useFirebase||firebaseAuth?.currentUser?.uid===uid;
    try {
      const result=await fn();
      if(!sameUser())return false;
      let synchronized = true;
      if(mutation){
        if(mutation.collection!=='none') {
          if(mutation.detachLinks){
            const {resource,items}=resourceDetachRows(result);
            snapshotCoordinator.retain('resources',resource.id);
            for(const row of items)snapshotCoordinator.retain('items',row.id);
            setData(previous=>applyMutation(previous,mutation,result));
          }else if(mutation.removeWithLinks){
            const rows=resourceRemovalRows(result,mutation.deleteId);
            snapshotCoordinator.retain('resources',mutation.deleteId);
            for(const row of rows)snapshotCoordinator.retain('items',row.id);
            setData(previous=>applyMutation(previous,mutation,result));
          }else if(mutation.bulkInsert){
            const rows=bulkMutationRows(result);
            for(const row of rows) snapshotCoordinator.retain(mutation.collection,row.id);
            setData(previous=>applyMutation(previous,mutation,result));
          }else{
            const id=mutation.deleteId||(result&&typeof result==='object'&&'id' in result&&typeof result.id==='string'?result.id:'');
          if(!id){
            // A write may have succeeded even if the response shape changed. Reconcile once.
            synchronized=await load(true);
          }else {
            snapshotCoordinator.retain(mutation.collection,id);
            setData(previous=>applyMutation(previous,mutation,result));
          }
          }
        }
      } else synchronized=await load(true);
      if(!sameUser())return false;
      if(!synchronized) {
        notify({kind:'error',icon:'sync',title:'Saved, but sync failed',detail:'Your change may be saved. Refresh to verify before trying again.'});
        return true; // Avoid creating a duplicate if the user retries a successful write.
      }
      if(feedback)notify({kind:'success',...feedback});
      return true;
    } catch(e) {
      if(sameUser())notify({kind:'error',title:'Could not save changes',detail:e instanceof Error?e.message:'Please try again. Your edits are still here.'});
      return false;
    } finally {resourceRemovalBusyRef.current=false;mutationBusyRef.current=false;setBusy(false);}
  };
  const scrollCourses = (direction: -1 | 1) => {
    const scroller = courseScrollerRef.current;
    if (!scroller) return;
    const card = scroller.querySelector<HTMLElement>('.home-course-tile');
    if (!card) return;
    const gap = Number.parseFloat(window.getComputedStyle(scroller).columnGap) || 0;
    scroller.scrollBy({ left: direction * (card.getBoundingClientRect().width + gap), behavior: reducedFocusMotion ? 'instant' : 'smooth' });
  };
  const syncCourseScroll = () => {
    const scroller = courseScrollerRef.current;
    const card = scroller?.querySelector<HTMLElement>('.home-course-tile');
    if (!scroller || !card) return;
    const gap = Number.parseFloat(window.getComputedStyle(scroller).columnGap) || 0;
    const cardStep = card.getBoundingClientRect().width + gap;
    if (!cardStep) return;
    setCourseOverflow(scroller.scrollWidth > scroller.clientWidth + 2);
    setCourseScrollIndex(Math.round(scroller.scrollLeft / cardStep));
    setVisibleCourseCards(Math.max(1, Math.round((scroller.clientWidth + gap) / cardStep)));
    setCanScrollNextCourse(scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 2);
  };
  const activeCourseIds = useMemo(()=>new Set(data.courses.filter(c=>!c.archived).map(c=>c.id)),[data.courses]);
  // An optimistic write updates canonical data immediately. Only the *list projection*
  // temporarily treats the animating item as open, so it doesn't vanish mid-checkmark.
  const presentedItems=useMemo(()=>presentCompletingItems(data.items,completionPhases),[data.items,completionPhases]);
  const tasks = useMemo(()=>presentedItems.filter(i=>isActionable(i)&&(!i.course_id||activeCourseIds.has(i.course_id))),[presentedItems,activeCourseIds]);
  const today=localToday();
  const openTasks = useMemo(()=>tasks.filter(i=>!i.done),[tasks]);
  const todayWork = useMemo(()=>todayPriorities(openTasks,today),[openTasks,today]);
  const workSummary = useMemo(()=>summarizeWork(openTasks,today),[openTasks,today]);
  const upcoming = useMemo(()=>upcomingDeadlines(openTasks,today),[openTasks,today]);
  const studyGroups = useMemo(()=>todayStudyCourses(data.courses,presentedItems,today),[data.courses,presentedItems,today]);
  const needsStudySetup=!data.semesters.length&&!data.courses.length;
  const completedItemIds = useMemo(()=>new Set(data.items.filter(item=>item.done).map(item=>item.id)),[data.items]);
  useEffect(() => {
    // Keep carousel labels accurate across responsive breakpoints and data changes.
    const refresh = () => syncCourseScroll();
    refresh();
    const scroller = courseScrollerRef.current;
    if (!scroller) return;
    const observer = new ResizeObserver(refresh);
    observer.observe(scroller);
    if (scroller.firstElementChild) observer.observe(scroller.firstElementChild);
    return () => observer.disconnect();
  }, [studyGroups.length, tab, snapshotReady]);
  const calendarDays=useMemo(()=>nextSevenDays(today,openTasks),[today,openTasks]);
  const homeAgenda=useMemo(()=>homeSelectedDate?agendaForDate(openTasks,homeSelectedDate):[],[homeSelectedDate,openTasks]);
  const filteredPriorities=useMemo(()=>todayWork.filter(i=>priorityFilter==='all'||(priorityFilter==='course'?!!i.course_id:!i.course_id)),[todayWork,priorityFilter]);
  const completedPriorities=useMemo(()=>completedHomePriorities(tasks,today).filter(i=>priorityFilter==='all'||(priorityFilter==='course'?!!i.course_id:!i.course_id)),[tasks,today,priorityFilter]);
  const hour=new Date(now*1000).getHours();
  const hello=hour<12?'Good morning':hour<17?'Good afternoon':'Good evening';
  const firstName=user?.displayName?.trim().split(/\s+/)[0]||'';
  const profileName=user?.displayName?.trim()||aulenoBrand.name;
  const profileInitials=profileName.split(/\s+/).slice(0,2).map(part=>part[0]?.toUpperCase()||'').join('');
  const dateLabel=clockReady?formatLocalDate(now*1000):'—';
  const timeLabel=clockReady?formatLocalClock(now*1000):'--:--';
  const active=focusPreview??data.sessions.find(s=>s.status==='running'||s.status==='paused');
  const activeFocusItem=active?.item_id?data.items.find(i=>i.id===active.item_id):undefined;
  const activeFocusLabel=activeFocusItem?focusTaskLabel(activeFocusItem):
    (active&&data.courses.find(c=>c.id===active.course_id)?.title)||'General focus';
  const immersive=tab==='focus'&&focusImmersive;
  useEffect(()=>{
    if(tab!=='focus')setFocusImmersive(false);
  },[tab]);
  useEffect(()=>{
    if(!immersive){
      if(immersiveWasOpen.current)immersiveButton.current?.focus();
      immersiveWasOpen.current=false;
      return;
    }
    immersiveWasOpen.current=true;
    immersiveExit.current?.focus();
    let restore: (()=>Promise<void>)|undefined;
    const entered=fullscreenTransition.current.then(async()=>{restore=await enterDesktopFocusFullscreen();}).catch(()=>{});
    fullscreenTransition.current=entered;
    return ()=>{fullscreenTransition.current=entered.then(async()=>{await restore?.();}).catch(()=>{});};
  },[immersive]);
  useEffect(()=>{
    if(!immersive)return;
    const handleEscape=(event:KeyboardEvent)=>{
      if(event.key==='Escape'&&!event.defaultPrevented&&!finishReview&&!document.querySelector('dialog[open]')){
        event.preventDefault();
        setFocusImmersive(false);
      }
    };
    window.addEventListener('keydown',handleEscape);
    return ()=>window.removeEventListener('keydown',handleEscape);
  },[immersive,finishReview]);
  // A Firestore snapshot only initializes a clock when it truly represents a
  // new session or externally changed status; local API responses never reset
  // the clock's fractional second and therefore cannot make it jump backward.
  useEffect(()=>{
    setFocusClock(previous=>{
      if(!active)return null;
      if(previous?.sessionId===active.id&&previous.status===active.status)return previous;
      return recoverFocusClock(active,Date.now(),performance.now());
    });
  },[active?.id,active?.status,active?.started_at,active?.pause_started_at,active?.accumulated_pause_seconds]);
  const focusClockAt=(session:FocusSession,wallMs:number,monoMs:number)=>
    focusClock?.sessionId===session.id&&focusClock.status===session.status
      ?focusClock:recoverFocusClock(session,wallMs,monoMs);
  const currentWeekStart=useMemo(()=>{const d=new Date();d.setHours(0,0,0,0);const weekday=(d.getDay()+6)%7;d.setDate(d.getDate()-weekday);return Math.floor(d.getTime()/1000);},[today]);
  const {weekSeconds,totalSeconds}=useMemo(()=>{
    let weekly=0,all=0;
    for(const session of data.sessions){
      if(session.status!=='finished')continue;
      const seconds=session.focus_seconds||0;
      all+=seconds;
      if(session.ended_at&&session.ended_at>=currentWeekStart)weekly+=seconds;
    }
    return {weekSeconds:weekly,totalSeconds:data.focus_stats?.total_seconds ?? all};
  },[data.sessions,data.focus_stats,currentWeekStart]);
  const weekPct=Math.min(100,Math.round((weekSeconds/(weeklyGoal*3600))*100));
  const toggle=(item:Item)=>{
    if(resourceRemovalBusyRef.current||pendingItemsRef.current.has(item.id)||completingIds.has(item.id))return;
    if(!item.done)startCompletion(item.id);
    pendingItemsRef.current.add(item.id);
    setPendingItems(new Set(pendingItemsRef.current));
    setError('');
    // Instant feedback across Home, Tasks, Calendar, Course and PDF views.
    snapshotCoordinator.retain('items',item.id);
    setData(previous=>({...previous,items:previous.items.map(i=>i.id===item.id?{...i,done:!item.done,completed_at:item.done?null:Math.floor(Date.now()/1000)}:i)}));
    const activeUid=user?.uid||'local';
    void (async()=>{
      try {
        const response=await api<{item:Item;successor:Item|null}>(`/api/items/${item.id}/with-successor`,user,{method:'PATCH',body:{done:!item.done}});
        const saved=response.item;
        if(useFirebase&&firebaseAuth?.currentUser?.uid!==activeUid)return;
        snapshotCoordinator.retain('items',saved.id);
        if(response.successor)snapshotCoordinator.retain('items',response.successor.id);
        setData(previous=>{
          const updated=applyMutation(previous,{collection:'items'},saved);
          // An existing successor may already have a pending optimistic edit.
          return response.successor&&!pendingItemsRef.current.has(response.successor.id)
            ?applyMutation(updated,{collection:'items'},response.successor):updated;
        });
        if(!item.done&&saved.done)completionSaved(item.id);
        else if(!item.done)clearCompletion(item.id);

      }catch(e){
        if(useFirebase&&firebaseAuth?.currentUser?.uid!==activeUid)return;
        // Roll back only the completion fields; don't clobber a concurrent metadata edit.
        snapshotCoordinator.retain('items',item.id);
        clearCompletion(item.id);
        setData(previous=>({...previous,items:previous.items.map(i=>i.id===item.id?{...i,done:item.done,completed_at:item.completed_at??null}:i)}));
        notify({kind:'error',title:'Task update failed',detail:`${item.title}: ${e instanceof Error?e.message:'Please retry.'}`});
      }finally{
        pendingItemsRef.current.delete(item.id);
        setPendingItems(new Set(pendingItemsRef.current));
      }
    })();
  };
  const rememberCourse=(id:string)=>{
    setCourseId(id);
    if (id) {
      window.localStorage.setItem('studyhub-last-course',id);
      if (id !== courseId) {
        const course=data.courses.find(c=>c.id===id);
        const saved=Number(window.localStorage.getItem(`studyhub-last-week-${id}`));
        setWeekNumber(course && Number.isInteger(saved) && saved>=1 ? Math.min(saved,course.week_count) : 1);
      }
    } else setWeekNumber(1);
  };
  const rememberWeek=(week:number)=>{setWeekNumber(week);if(courseId)window.localStorage.setItem(`studyhub-last-week-${courseId}`,String(week));};
  // On initial load the last course comes from local storage rather than a
  // course-picker click. Restore its week too, without overriding later edits.
  const restoredCourseRef=useRef('');
  useEffect(()=>{
    const course=data.courses.find(c=>c.id===courseId);
    if(!course||restoredCourseRef.current===courseId)return;
    restoredCourseRef.current=courseId;
    const saved=Number(window.localStorage.getItem(`studyhub-last-week-${courseId}`));
    setWeekNumber(Number.isInteger(saved)&&saved>=1?Math.min(saved,course.week_count):1);
  },[courseId,data.courses]);
  const openCourse=(id:string,week?:number,landingItem?:Item,section?:'course-library'|'tasks'|'exam')=>{
    const course=data.courses.find(c=>c.id===id&&!c.archived);
    if(!course){setTab('courses');return;}
    const saved=Number(window.localStorage.getItem(`studyhub-last-week-${id}`))||1;
    const selected=Math.max(1,Math.min(course.week_count,week||saved));
    setCourseLandingItem(landingItem?{id:landingItem.id,weekNumber:landingItem.week_number}:null);
    setCourseSectionJump(section?previous=>({courseId:id,section,token:(previous?.token||0)+1}):null);
    rememberCourse(id);setWeekNumber(selected);
    window.localStorage.setItem(`studyhub-last-week-${id}`,String(selected));
    setTab('courses');
  };
  // Home date chips and sidebar Calendar share one destination: the selected-day agenda.
  const openCalendarDate=(date:string)=>{
    setTaskForm(false);
    setTaskJump(null);
    setCalendarJump(p=>({date,token:(p?.token||0)+1}));
    setTab('calendar');
  };
  // Course deadlines resolve to their exact semester/course/week and highlight the activity.
  // Personal deadlines stay in Tasks, highlighted without forcing an edit dialog.
  const openDeadlineDestination=(item:Item)=>{
    if(item.course_id && data.courses.some(c=>c.id===item.course_id&&!c.archived)){
      if(item.kind==='revision'&&item.week_number===null)openCourse(item.course_id,undefined,item,'exam');
      else openCourse(item.course_id,item.week_number||undefined,item);
      return;
    }
    setTaskForm(false);
    setTaskLandingMode(item.planned_date===today||item.due_date===today||isOverdue(item,today)?'today':'upcoming');
    setTaskJump(p=>({id:item.id,token:(p?.token||0)+1}));
    setTab('tasks');
  };
  const toggleHomeAgenda=(date:string)=>setHomeSelectedDate(previous=>previous===date?null:date);
  const showUpcomingTasks=()=>{
    setTaskForm(false);
    setTaskJump(null);
    setTaskLandingMode('upcoming');
    setTab('tasks');
  };
  const navigate=(target:Tab)=>{
    setQuickFocusOpen(false);
    if(target==='calendar'){openCalendarDate(today);return;}
    if(target==='tasks'){setTaskLandingMode('today');setTaskJump(null);}
    if(target==='courses')setCourseLandingItem(null);
    // Sidebar Resources is an independent browser, not an earlier course's linking context.
    linkIntentRef.current=null;
    if(target==='library'&&desktopBuild)setDesktopDestination(null);
    setTaskForm(false);
    setTab(target);
  };
  // Focus actions use an optimistic overlay and a separate in-flight lock: the controls
  // change immediately, without waiting for a six-collection refresh or blocking other UI.
  const focusRequest=async(
    preview:FocusSession|null,route:string,body?:unknown,
    onSuccess?:(saved:FocusSession)=>void,onFailure?:(message:string)=>void,interruptsFocus=true
  ):Promise<boolean>=>{
    if(focusBusyRef.current)return false;
    focusBusyRef.current=true;focusRevisionRef.current++;
    setFocusBusy(true);setFocusPreview(preview);setError('');
    setReaderFocusMessage('');
    const uid=user?.uid||'local';
    const sameUser=()=>!useFirebase||firebaseAuth?.currentUser?.uid===uid;
    try {
      const saved=await api<FocusSession>(route,user,{method:'POST',...(body!==undefined?{body}:{})});
      if(!sameUser())return false;
      focusRevisionRef.current++;
      setData(previous=>{
        const original = previous.sessions.find(s=>s.id===saved.id);
        const changedToFinished = saved.status==='finished' && original?.status!=='finished';
        const next = applyMutation(previous,{collection:'sessions'},saved);
        if (!changedToFinished || !previous.focus_stats) return next;
        return {...next,focus_stats:{...previous.focus_stats,
          total_seconds:previous.focus_stats.total_seconds + Math.max(0,saved.focus_seconds||0),
          completed_sessions:previous.focus_stats.completed_sessions+1}};
      });
      onSuccess?.(saved);
      return true;
    }catch(e){
      if(sameUser()){
        const detail=`${e instanceof Error?e.message:'Please retry.'} Refresh if another tab changed the session.`;
        if(desktopBuild&&pdf&&pdfSessionRef.current.active===pdf.key)setReaderFocusMessage(detail);
        notify({kind:'error',interruptsFocus,title:'Focus action failed',detail});
        onFailure?.(detail);
      }
      return false;
    }finally{
      if(sameUser()){
        focusBusyRef.current=false;
        setFocusPreview(null);setFocusBusy(false);
      }
    }
  };
  const startFocus=async(course:string,itemId:string,mode:FocusMode)=>{
    if(active||focusBusyRef.current||busy||mutationBusyRef.current)return;
    const item=data.items.find(i=>i.id===itemId);
    const wallMs=Date.now();
    const monoMs=performance.now();
    const timestamp=Math.floor(wallMs/1000);
    const optimistic:FocusSession={
      id:`pending-${wallMs}`,course_id:course||null,item_id:itemId||null,
      week_number:item?.week_number||null,mode,status:'running',started_at:timestamp,
      pause_started_at:null,accumulated_pause_seconds:0,ended_at:null,focus_seconds:null
    };
    setQuickFocusOpen(false);
    setFocusClock(startFocusClock(optimistic.id,wallMs,monoMs));
    await focusRequest(optimistic,'/api/sessions/start',{
      item_id:itemId||null,course_id:course||null,week_number:item?.week_number||null,mode,
      requested_at:timestamp
    }, saved=>setFocusClock(previous=>
      previous?.sessionId===optimistic.id ? rekeyFocusClock(previous,saved.id)
        :recoverFocusClock(saved,Date.now(),performance.now())),
    ()=>setFocusClock(null));
  };
  // Explicit course action starts the currently selected timer mode. Existing sessions are never replaced.
  const focusOnCourse=(id:string)=>{
    setFocusCourse(id);setFocusItem('');setPracticeMode(null);setTab('focus');
    if(!active&&!busy&&!focusBusyRef.current)void startFocus(id,'',focusMode);
  };
  const startQuickFocus=async()=>{
    if(active){setQuickFocusOpen(false);return;}
    setPracticeMode(null);
    setFocusCourse(quickFocusCourse);setFocusItem(quickFocusItem);setFocusMode(quickFocusMode);
    await startFocus(quickFocusCourse,quickFocusItem,quickFocusMode);
  };
  const startFrom=(i?:Item,courseContext='')=>{
    // Personal tasks have no course; the selector still needs to retain their item ID.
    setFocusCourse(i?(i.course_id||''):courseContext);setFocusItem(i?.id||'');
    setPracticeMode(null);
    setTab('focus');
  };
  const prepareExamPractice=async(paper:Resource,mode:FocusMode)=>{
    if(active||focusBusyRef.current||mutationBusyRef.current)return false;
    let task:Item|undefined;
    const ready=await act(async()=>{
      task=await api<Item>(`/api/resources/${paper.id}/practice-task`,user,{method:'POST'});
      return task;
    },{collection:'items'});
    if(!ready||!task)return false;
    startFrom(task);
    setPracticeMode(mode);
    return true;
  };
  const beginFocus=()=>void startFocus(focusCourse,focusItem,preparedFocusMode);
  const sessionAction=(verb:'pause'|'resume')=>{
    if(!active||focusBusyRef.current)return;
    const wallMs=Date.now();
    const monoMs=performance.now();
    const existing=focusClockAt(active,wallMs,monoMs);
    const nextClock=verb==='pause'
      ?pauseFocusClock(existing,wallMs,monoMs)
      :resumeFocusClock(existing,wallMs,monoMs);
    setFocusClock(nextClock);
    const preview=verb==='pause'
      ?previewPause(active,Math.floor(wallMs/1000))
      :previewResume(active,Math.floor(wallMs/1000));
    const body=verb==='pause'
      ?{displayed_seconds:focusClockSeconds(nextClock,wallMs,monoMs)}
      :{requested_at:Math.floor(wallMs/1000)};
    void focusRequest(preview,`/api/sessions/${active.id}/${verb}`,body,
      undefined,()=>setFocusClock(existing));
  };
  const reviewFinish=()=>{
    if(!active||focusBusyRef.current)return;
    const wallMs=Date.now();
    const monoMs=performance.now();
    const existing=focusClockAt(active,wallMs,monoMs);
    const stopped=pauseFocusClock(existing,wallMs,monoMs);
    const seconds=Math.min(86400,focusClockSeconds(stopped,wallMs,monoMs));
    setFocusClock(stopped);
    setReviewLimit(seconds);setFinishSeconds(String(seconds));setFocusReviewIssue('');setFinishReview(true);
    if(active.status==='running'){
      // Freeze at the clicked second even if the network takes several seconds.
      void focusRequest(previewPause(active,Math.floor(wallMs/1000)),`/api/sessions/${active.id}/pause`,
        {displayed_seconds:seconds},
        saved=>{
          // The backend can only reduce the counted duration, never inflate it.
          const serverLimit=Math.max(0,saved.started_at!==undefined
            ?Math.floor((saved.pause_started_at! - saved.started_at - saved.accumulated_pause_seconds)) :seconds);
          const limit=Math.min(seconds,serverLimit);
          setReviewLimit(limit);
          setFinishSeconds(previous=>String(Math.min(Number(previous)||0,limit)));
          // A server correction is exceptional (e.g. device clock skew); ensure
          // the visible paused stopwatch still agrees with what can be saved.
          if(limit<seconds)setFocusClock(current=>current?.sessionId===active.id
            ?{...current,elapsedMs:limit*1000}:current);
        },()=>{setFocusClock(existing);setFinishReview(false);});
    }
  };
  const discardEmptyFocus=async(identifier:string)=>{
    if(focusBusyRef.current)return;
    focusBusyRef.current=true;
    focusRevisionRef.current++;
    setFocusBusy(true);
    const uid=user?.uid||'local';
    const sameUser=()=>!useFirebase||firebaseAuth?.currentUser?.uid===uid;
    try{
      // Zero-second sessions have no study time to record. Deleting also releases
      // the active-session guard atomically, without changing focus statistics.
      await api<void>(`/api/sessions/${identifier}`,user,{method:'DELETE'});
      if(!sameUser())return;
      focusRevisionRef.current++;
      setData(previous=>({...previous,sessions:previous.sessions.filter(s=>s.id!==identifier)}));
      setFocusPreview(null);
      setFocusClock(null);
      setFinishReview(false);
      if(desktopBuild&&pdf&&pdfSessionRef.current.active===pdf.key)setReaderFocusMessage('Empty session discarded.');
      notify({kind:'info',title:'Empty session discarded',detail:'No study time was recorded.'});
    }catch(e){
      if(sameUser()){
        const detail=e instanceof Error?e.message:'Please try again.';
        setFocusReviewIssue(detail);
        notify({kind:'error',title:'Could not discard session',detail});
      }
    }finally{
      if(sameUser()){
        focusBusyRef.current=false;
        setFocusBusy(false);
      }
    }
  };
  const finish=()=>{
    if(!active||focusBusyRef.current||active.status!=='paused')return;
    const confirmed=Number(finishSeconds);
    if(!Number.isInteger(confirmed)||confirmed<0||confirmed>reviewLimit)return;
    setFocusReviewIssue('');
    if(confirmed===0){void discardEmptyFocus(active.id);return;}
    void focusRequest(null,`/api/sessions/${active.id}/finish`,{confirmed_seconds:confirmed},
      saved=>{setFinishReview(false);setFocusClock(null);
        if(desktopBuild&&pdf&&pdfSessionRef.current.active===pdf.key)setReaderFocusMessage('Saved · '+formatFocusDuration(saved.focus_seconds??confirmed)+' focused');
        notify({kind:'success',illustration:'session-complete',title:'Focus session saved',detail:`${formatFocusDuration(saved.focus_seconds??confirmed)} recorded.`});},
      setFocusReviewIssue,false);
  };
  const readDrive=useCallback(async<T,>(key:DriveRead,route:string,commit:(result:T)=>void,fail:(error:unknown)=>void,settled?:()=>void)=>{
    if((useFirebase&&!user)||driveReads.current[key])return;
    const controller=new AbortController();
    driveReads.current[key]=controller;
    try{
      const result=await api<T>(route,user,{signal:controller.signal});
      if(driveReads.current[key]===controller)commit(result);
    }catch(error){
      if(driveReads.current[key]===controller)fail(error);
    }finally{
      if(driveReads.current[key]===controller){
        delete driveReads.current[key];
        settled?.();
      }
    }
  },[user]);
  const loadDriveStatus=useCallback(()=>{
    setDriveStatusState('loading');
    void readDrive<DriveStatus>('status','/api/drive/status',result=>{
      setDrive(result);setDriveStatusState('ready');
    },()=>setDriveStatusState('error'));
  },[readDrive]);
  const loadIndex=useCallback(()=>{
    setDriveIndexState('loading');
    void readDrive<DriveIndexResponse>('index','/api/drive/index',result=>{
      setSourceFolder(result.folder);setIndexedFiles(result.files);setDriveIndexState('ready');
    },()=>setDriveIndexState('error'));
  },[readDrive]);
  const resourcesActive=tab==='library'&&snapshotReady&&authReady&&(!useFirebase||!!user);
  const driveDiscoveryActive=!desktopBuild&&(resourcesActive||pdfPickerOpen);
  useEffect(()=>{
    if(driveDiscoveryActive&&driveStatusState==='idle')loadDriveStatus();
  },[driveDiscoveryActive,driveStatusState,loadDriveStatus]);
  useEffect(()=>{
    if(driveDiscoveryActive&&drive.connected&&driveIndexState==='idle')loadIndex();
  },[driveDiscoveryActive,drive.connected,driveIndexState,loadIndex]);
  const browseDrive=useCallback((folderId:string,token?:string)=>{
    setDriveBusy(true);setDriveFolderError('');
    void readDrive<DriveList>('folder',
      `/api/drive/files?folder_id=${encodeURIComponent(folderId)}${token?`&page_token=${encodeURIComponent(token)}`:''}`,
      result=>{
        setDriveFiles(existing=>token?[...existing,...result.files]:result.files);
        setDriveNext(result.nextPageToken||null);setDriveFolderLoaded(folderId);
      },error=>setDriveFolderError(error instanceof Error?error.message:'Drive browsing failed'),
      ()=>setDriveBusy(false));
  },[readDrive]);
  const changeFolder=(next:typeof folderPath)=>{
    driveReads.current.folder?.abort();delete driveReads.current.folder;
    setDriveFolderError('');setDriveBusy(false);setFolderPath(next);
  };
  const openFolder=(folder:DriveEntry)=>changeFolder([...folderPath,{id:folder.id,name:folder.name}]);
  const backFolder=()=>changeFolder(folderPath.slice(0,-1));
  const connectDrive=()=>void act(async()=>{const result=await api<{authorization_url:string}>('/api/drive/connect',user);window.location.assign(result.authorization_url);},{collection:'none'});
  // Opening a document is a read, not a mutation. Show feedback immediately, and
  // keep it independent of the global save lock. Only the newest request can win.
  const previewPdf=(fileId:string,title:string,resourceId?:string,lastPage=1,context:PdfOpenContext={})=>{
    const key=resourceId ? `resource:${resourceId}` : `drive:${fileId}`;
    const resource=data.resources.find(entry=>entry.id===resourceId);
    const activity=context.activity&&context.activity.course_id===resource?.course_id?context.activity:undefined;
    const readingWeek=activity?.week_number??(resource&&!isExamResource(resource.kind)
      ? resource.week_number??context.weekNumber??(tab==='courses'&&resource.course_id===courseId?weekNumber:undefined)
      : undefined);
    const activityId=activity?.id;
    if(pdfSessionRef.current.tabs.some(tab=>tab.key===key)){
      cancelPdfOpening();
      updatePdfSession(state=>placePdf({...state,tabs:state.tabs.map(tab=>tab.key===key
        ? {...tab,weekNumber:readingWeek,activityId} : tab)},key,context.beside));
      return;
    }
    // Avoid unnecessary repeated downloads when the identical file is loading.
    const requestKey=JSON.stringify([key,readingWeek,activityId,context.beside]);
    if(pdfPendingRequestRef.current===requestKey)return;
    const trigger=document.activeElement;
    if(trigger instanceof HTMLElement&&!trigger.closest('.pdf-opening'))pdfOpeningTrigger.current=trigger;
    pdfPendingRequestRef.current=requestKey;
    const {requestId,controller}=pdfRequestGateRef.current.begin();
    const local = resourceId ? undefined : readLocalPdf(user?.uid ?? 'local', key);
    const page=Math.max(1,Math.floor(local?.page ?? lastPage)||1);
    setPdfOpening({requestId,fileId,title,resourceId,page,context,status:'loading'});
    void (async()=>{
      let timedOut=false;
      const timeout=window.setTimeout(()=>{timedOut=true;controller.abort();},PDF_FETCH_TIMEOUT_MS);
      try{
        if(pdfSessionRef.current.tabs.length>=maxPdfTabs)throw new Error(`Close a PDF tab before opening another. Up to ${maxPdfTabs} can be open.`);
        const availableBytes=pdfSessionRef.current.tabs.reduce((remaining,tab)=>remaining-tab.bytes,maxPdfTabBytes);
        const cached=pdfCache.get(fileId);
        const download=resource?.source==='local'||(desktopBuild&&resource?.source==='drive'&&resource.id!==resource.drive_file_id)
          ? pdfBlob(`/api/desktop/pdfs/${encodeURIComponent(resource.id)}`,user,controller.signal,undefined,undefined,availableBytes)
          : pdfBlob(`/api/drive/files/${encodeURIComponent(fileId)}/pdf`,user,controller.signal,cached,progress=>{
            setPdfOpening(current=>current?.requestId===requestId&&current.status==='loading'?{...current,progress}:current);
          },availableBytes);
        const [body, reader]=await Promise.all([download,import('@/components/pdf-workspace')]);
        if(controller.signal.aborted||!pdfRequestGateRef.current.isCurrent(requestId))return;
        if(pdfSessionRef.current.tabs.reduce((sum,tab)=>sum+tab.bytes,body.blob.size)>maxPdfTabBytes){
          throw new Error('Close a PDF tab to make room for this document.');
        }
        if(body.etag)pdfCache.store(fileId,{blob:body.blob,etag:body.etag});
        else pdfCache.remove(fileId);
        const url=URL.createObjectURL(body.blob);
        const zoom=pdfSessionRef.current.tabs.find(tab=>tab.fileId===fileId)?.zoom??readPdfZoom(user?.uid??'local',fileId);
        const document: OpenPdf={key,fileId,url,title,resourceId,courseId:resource?.course_id,weekNumber:readingWeek,activityId,page,zoom,
          bytes:body.blob.size,marks:local?.marks??[],marksStatus:resourceId?'idle':'ready',Workspace:reader.PdfWorkspace};
        updatePdfSession(state=>placePdf({...state,tabs:[...state.tabs,document]},key,context.beside));
        setPdfOpening(null);
      }catch(e){
        if(!pdfRequestGateRef.current.isCurrent(requestId))return;
        const cancelled=controller.signal.aborted&&!timedOut;
        if(cancelled)return;
        controller.abort();
        pdfCache.remove(fileId);
        const offline=!desktopBuild&&!navigator.onLine;
        const canRelink=resource?.source==='local'&&resource.local_mode==='link'&&e instanceof ApiRequestError&&[404,415].includes(e.status);
        const message=canRelink?`The linked file is unavailable. Locate it to keep your ${aulenoBrand.name} link.`:
          offline?'Reconnect to the internet, then try opening the PDF again.':
          timedOut?(resource?.source==='local'?'The PDF took too long to read. Try again.':'The PDF took too long to download. Try again, or open it from Google Drive.'):
          e instanceof Error?e.message:'Could not open this PDF.';
        setPdfOpening({requestId,fileId,title,resourceId,page,context,status:'error',message,canRelink,offline});
      }finally{
        window.clearTimeout(timeout);
        if(pdfRequestGateRef.current.isCurrent(requestId))pdfPendingRequestRef.current=null;
        pdfRequestGateRef.current.release(requestId,controller);
      }
    })();
  };
  const flushPdfBookmark=useCallback(()=>{
    if(pdfBookmarkTimerRef.current){clearTimeout(pdfBookmarkTimerRef.current);pdfBookmarkTimerRef.current=null;}
    const pending=[...pdfBookmarkPendingRef.current];
    pdfBookmarkPendingRef.current.clear();
    if(!pending.length)return;
    const owner=pdfOwnerVersion.current;
    const batch={};
    for(const [id] of pending)pdfBookmarkInFlightRef.current.set(id,batch);
    const positions=new Map(pending);
    setData(previous=>({...previous,resources:previous.resources.map(resource=>{
      const page=positions.get(resource.id);
      return page===undefined?resource:{...resource,last_page:page};
    })}));
    // Serialize bookmark writes so a slow previous page cannot overwrite a newer page.
    pdfBookmarkWriteRef.current=pdfBookmarkWriteRef.current.catch(()=>{}).then(async()=>{
      for(const [id,page] of pending){
        if(owner!==pdfOwnerVersion.current)return;
        try{await api(`/api/resources/${id}/reading-position`,user,{method:'PATCH',body:{page},timeoutMs:10000});}
        catch(e){if(owner===pdfOwnerVersion.current)setError(`Reading position could not be saved. ${e instanceof Error?e.message:''}`);}
        finally{if(pdfBookmarkInFlightRef.current.get(id)===batch)pdfBookmarkInFlightRef.current.delete(id);}
      }
    });
  },[user]);
  const changeDesktopWorkspace=async(action:()=>Promise<boolean>,returnToSettings=false)=>{
    if(desktopChangeRef.current)return;
    desktopChangeRef.current=true;
    setDesktopChanging(true);
    try{
      snapshotCoordinator.cancel();
      setRefreshing(false);
      flushPdfBookmark();
      await pdfBookmarkWriteRef.current;
      if(await action()){
        if(returnToSettings)sessionStorage.setItem('studyhub-after-workspace-move','1');
        window.location.reload();
      }
    }finally{
      desktopChangeRef.current=false;
      setDesktopChanging(false);
    }
  };
  const openDesktopWorkspace=(workspace:DesktopWorkspace)=>changeDesktopWorkspace(async()=>{
    await switchDesktopWorkspace(workspace);
    return true;
  });
  const cancelPdfOpening=()=>{
    pdfRequestGateRef.current.cancel();pdfPendingRequestRef.current=null;
    setPdfOpening(null);
    const trigger=pdfOpeningTrigger.current;
    pdfOpeningTrigger.current=null;
    if(trigger?.isConnected)trigger.focus({preventScroll:true});
  };
  const closePdf=()=>{
    cancelPdfOpening();
    setPdfPickerOpen(false);
    flushPdfBookmark();
    for(const document of pdfSessionRef.current.tabs)URL.revokeObjectURL(document.url);
    updatePdfSession(()=>emptyPdfSession);
  };
  const closePdfTab=(key:string)=>{
    const document=pdfSessionRef.current.tabs.find(tab=>tab.key===key);
    if(!document)return;
    flushPdfBookmark();
    URL.revokeObjectURL(document.url);
    updatePdfSession(state=>removePdf(state,key));
  };
  const disconnectDrive=()=>void act(async()=>{
    const generation=driveGeneration.current;
    await api('/api/drive/disconnect',user,{method:'DELETE'});
    if(driveGeneration.current!==generation)return;
    closePdf();pdfCache.clear();resetDriveDiscovery(drive.configured);
  },{collection:'none'},{title:'Google Drive disconnected',detail:'Existing linked resources are kept.'});
  // Prevent old requests and blob URLs surviving page unmount.
  useEffect(()=>()=>{
    pdfRequestGateRef.current.cancel();pdfPendingRequestRef.current=null;
    pdfCache.clear();
    if(pdfBookmarkTimerRef.current)clearTimeout(pdfBookmarkTimerRef.current);
    pdfOwnerVersion.current++;
    for(const document of pdfSessionRef.current.tabs)URL.revokeObjectURL(document.url);
  },[pdfCache]);
  const openStudyResource=(r:Resource,activity?:Item,context:PdfOpenContext={})=>{
    const file=resourcePdfId(r);
    if(file)previewPdf(file,r.title,r.id,r.last_page,{...context,activity});
    else if(!context.beside&&r.url)window.open(r.url,'_blank','noopener,noreferrer');
  };
  const locatePdf=async (opening:PdfOpening)=>{
    if(!opening.resourceId||relinking)return;
    setRelinking(true);
    try{
      const result=await relinkDesktopPdf(opening.resourceId);
      if(result&&pdfRequestGateRef.current.isCurrent(opening.requestId)){
        previewPdf(opening.fileId,opening.title,opening.resourceId,opening.page,opening.context);
      }
    }catch(error){
      setPdfOpening(current=>current?.requestId===opening.requestId
        ? {...current,message:error instanceof Error?error.message:'Could not locate this PDF.'}:current);
    }finally{setRelinking(false);}
  };
  const openTaskResource=(item:Item)=>{
    const documents=activityResources(item,data.resources);
    const r=documents.find(entry=>entry.id===item.resource_id)||documents[0];
    if(!r){setError('The linked document is no longer available. Check the Course Library.');return;}
    openStudyResource(r,item);
  };
  const chooseReaderPdf=(choice:PdfChoice)=>{
    setPdfPickerOpen(false);
    if(choice.openKey)updatePdfSession(state=>selectPdf(state,choice.openKey!));
    else if(choice.resource)openStudyResource(choice.resource);
    else if(choice.fileId)previewPdf(choice.fileId,choice.title);
  };
  const minimizeReading=()=>{
    flushPdfBookmark();
    updatePdfSession(state=>({...state,minimized:true}));
  };
  const goToLocalPdfs=(destination:DesktopDestination={})=>{
    if(pdfSessionRef.current.tabs.length)minimizeReading();
    setPdfPickerOpen(false);
    setDesktopDestination(destination);
    setTab('library');
  };

  useEffect(()=>{
    const saveWhenHidden=()=>{if(document.visibilityState==='hidden')flushPdfBookmark();};
    document.addEventListener('visibilitychange',saveWhenHidden);
    return ()=>document.removeEventListener('visibilitychange',saveWhenHidden);
  },[flushPdfBookmark]);
  const changePdfPage=(key:string,next:number)=>{
    const document=pdfSessionRef.current.tabs.find(tab=>tab.key===key);
    if (!document) return;
    const page=Math.max(1,Math.min(maxPdfPage,Math.floor(next)||1));
    if(document.page===page)return;
    updatePdfSession(state=>({...state,tabs:state.tabs.map(tab=>tab.key===key?{...tab,page}:tab)}));
    if (document.resourceId) {
      const id=document.resourceId;
      snapshotCoordinator.retain('resources',id);
      pdfBookmarkPendingRef.current.set(id,page);
      if(pdfBookmarkTimerRef.current)clearTimeout(pdfBookmarkTimerRef.current);
      pdfBookmarkTimerRef.current=setTimeout(flushPdfBookmark,650);
    } else {
      try{writeLocalPdf(user?.uid??'local',key,{page});}catch{/* The open tab still remembers the page. */}
    }
  };
  const changePdfZoom=(key:string,next:string)=>{
    const document=pdfSessionRef.current.tabs.find(tab=>tab.key===key);
    const zoom=normalizePdfZoom(next);
    if(!document||!zoom||document.zoom===zoom)return;
    savePdfZoom(user?.uid??'local',document.fileId,zoom);
    updatePdfSession(state=>({...state,tabs:state.tabs.map(tab=>tab.fileId===document.fileId?{...tab,zoom}:tab)}));
  };
  const loadPdfMarks=async(key:string)=>{
    const document=pdfSessionRef.current.tabs.find(tab=>tab.key===key);
    if(!document?.resourceId || document.marksStatus==='loading' || document.marksStatus==='ready')return;
    const update=(changes:Partial<Pick<StudyPdf,'marks'|'marksStatus'>>)=>updatePdfSession(state=>({
      ...state,tabs:state.tabs.map(tab=>tab.url===document.url?{...tab,...changes}:tab),
    }));
    update({marksStatus:'loading'});
    try{
      const marks=await api<PdfPageMark[]>(`/api/resources/${encodeURIComponent(document.resourceId)}/pdf-marks`,user,{timeoutMs:10000});
      update({marks,marksStatus:'ready'});
    }catch{update({marksStatus:'error'});}
  };
  const changePdfMark=async(key:string,change:PdfMarkChange)=>{
    const document=pdfSessionRef.current.tabs.find(tab=>tab.key===key);
    if(!document)return;
    const id=document.resourceId;
    const owner=pdfOwnerVersion.current;
    const mark=id ? await api<PdfPageMark>(`/api/resources/${encodeURIComponent(id)}/pdf-mark`,user,{method:'PATCH',body:change,timeoutMs:10000}) : change;
    if(owner!==pdfOwnerVersion.current)return;
    if(!id){
      const marks=applyPdfMark(readLocalPdf(user?.uid??'local',key).marks,mark);
      if(marks.length>80)throw new Error('Remove a bookmark or note before marking another page.');
      writeLocalPdf(user?.uid??'local',key,{marks});
    }
    updatePdfSession(state=>({...state,tabs:state.tabs.map(tab=>tab.url===document.url?{...tab,marks:applyPdfMark(tab.marks,mark)}:tab)}));
  };
  const resourceLinks=useMemo(()=>driveLinksByFile(data.resources),[data.resources]);
  const driveIndex=useMemo(()=>indexedFiles.map(file=>({...file,links:resourceLinks.get(file.id)??[]})),[indexedFiles,resourceLinks]);
  const linkPaperOptions=linkKind==='exam_solution'?availableExamPapers(data.resources,linkCourse):[];
  const unavailableLinkPaper=linkKind==='exam_solution'&&Boolean(linkPaper)&&!linkPaperOptions.some(p=>p.id===linkPaper);
  const linkDriveFile=(file:Pick<DriveEntry,'id'|'name'>)=>{
    if(mutationBusyRef.current||selectedPdfId!==file.id||resourceLinks.has(file.id)||unavailableLinkPaper)return;
    const generation=driveGeneration.current;
    setLinkingFileId(file.id);
    void act(async()=>{
      if(!linkCourse)throw new Error('Select a course before linking a PDF');
      return api<Resource>('/api/resources',user,{method:'POST',body:{course_id:linkCourse,week_number:isExamResource(linkKind)||linkScope==='course'?null:linkWeek,title:file.name,kind:linkKind,source:'drive',drive_file_id:file.id,item_id:isExamResource(linkKind)||linkScope==='course'?null:(linkItem||null),exam_paper_id:linkKind==='exam_solution'?(linkPaper||null):null}});
    },{collection:'resources'},{title:'PDF linked',detail:`${file.name} added to your course.`}).finally(()=>{
      if(driveGeneration.current===generation)setLinkingFileId(null);
    });
  };
  const selectBackupFolder=()=>void act(async()=>{
    if(currentFolder.id==='root')throw new Error('Choose the Goodnotes backup folder, not the root of your Drive');
    const generation=driveGeneration.current;
    const result=await api<{folder:DriveSource}>('/api/drive/source-folder',user,{method:'POST',body:{folder_id:currentFolder.id}});
    if(driveGeneration.current!==generation)return;
    driveReads.current.index?.abort();delete driveReads.current.index;
    setSourceFolder(result.folder);setSelectedPdfId(null);
    if(sourceFolder?.folder_id!==result.folder.folder_id){
      setIndexedFiles([]);setVisibleCount(30);setDriveIndexState('ready');
    }else setDriveIndexState('idle');
  },{collection:'none'},{title:'Backup folder selected',detail:'Ready to scan Goodnotes PDFs.'});
  const scanBackup=async()=>{
    if(scanBusyRef.current||mutationBusyRef.current)return;
    const generation=driveGeneration.current;
    scanBusyRef.current=true;setScanBusy(true);setError('');
    try {
      const result=await api<DriveScanResponse>('/api/drive/scan',user,{method:'POST'});
      if(driveGeneration.current!==generation)return;
      driveReads.current.index?.abort();delete driveReads.current.index;
      setIndexedFiles(result.files);setDriveIndexState('ready');
      setSourceFolder(f=>f?{...f,scanned_at:result.scanned_at}:f);
      setVisibleCount(30);
      notify({kind:'success',icon:'file',title:'Drive scan completed',detail:`${result.count} PDFs indexed.`});
    }catch(e){
      if(driveGeneration.current===generation){
        const rateLimited=e instanceof ApiRequestError&&e.status===429;
        notify({kind:rateLimited?'warning':'error',title:rateLimited?'Drive scan rate-limited':'Drive scan failed',
          detail:rateLimited?'Wait a moment before retrying.':e instanceof Error?e.message:'Try again.',
          action:{label:'Retry scan',onClick:()=>{void scanBackup();}}});
      }
    }finally{
      if(driveGeneration.current===generation){scanBusyRef.current=false;setScanBusy(false);}
    }
  };
  const selectedIndexed=driveIndex.find(f=>f.id===selectedPdfId);
  const selectedBrowsePdf=driveFiles.find(f=>f.id===selectedPdfId&&f.mimeType==='application/pdf');
  const selectedPdf=selectedIndexed??selectedBrowsePdf;
  const selectedPdfSuggestion=selectedPdf?fileSuggestion(selectedPdf,data):null;
  const choosePdf=(entry:DriveEntry|DriveIndexed)=>{
    // Never carry course/week selections from a different file into a new link.
    if(bulkMode){toggleBulkFile(entry);return;}
    setSelectedPdfId(entry.id);
    setLinkPaper('');
    const suggestion=fileSuggestion(entry,data);
    const intended=linkIntentRef.current;
    setLinkCourse(intended?.paperId?intended.courseId:suggestion?.course_id||intended?.courseId||'');
    setLinkWeek(suggestion?.week_number||intended?.week||1);
    setLinkScope(suggestion?( ['textbook','handwritten'].includes(suggestion.kind)?'course':'week'):(intended?.scope||'week'));
    setLinkKind(intended?.paperId?'exam_solution':suggestion?.kind||intended?.kind||'handwritten');
    if(intended?.paperId){setLinkScope('course');setLinkPaper(intended.paperId);}
    setLinkItem('');
    if(window.innerWidth<=900){window.requestAnimationFrame(()=>linkPanelRef.current?.scrollIntoView({behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth',block:'start'}));}
  };
  const indexedVisible=useMemo(()=>resourcesActive?filterIndexedPdfs(driveIndex,indexFilter,indexSearch):[],[resourcesActive,driveIndex,indexFilter,indexSearch]);
  const currentFolder=folderPath.at(-1)!;
  const folderBrowserVisible=drive.connected&&(foldersExpanded||(driveIndexState==='ready'&&!sourceFolder));
  const currentFolderLoaded=driveFolderLoaded===currentFolder.id;
  const listedIndexedPdfs=indexedVisible.slice(0,visibleCount);
  const discoveryLoading=scanBusy||driveIndexState==='loading';
  const clearDiscoveryFilters=()=>{
    setIndexSearch('');setIndexFilter('all');setVisibleCount(30);
    discoverySearch.current?.focus();
  };
  const findPdfsToLink=()=>{
    const target=discoverySearch.current??driveFolderHeading.current??driveSourceAction.current;
    target?.focus();
  };
  const readerResource=pdf?.resourceId?data.resources.find(resource=>resource.id===pdf.resourceId):undefined;
  const readerCourse=pdf?.courseId?data.courses.find(course=>course.id===pdf.courseId):undefined;
  useEffect(()=>{
    if(resourcesActive&&folderBrowserVisible&&!currentFolderLoaded)browseDrive(currentFolder.id);
  },[resourcesActive,folderBrowserVisible,currentFolderLoaded,currentFolder.id,browseDrive]);

  if (desktopBuild&&desktopSetup&&!desktopSetup.initialized) return <DesktopWelcome theme={theme} onToggleTheme={toggleTheme}
    onSample={desktopSetup.beta?()=>openDesktopWorkspace('sample'):undefined}
    onSetup={async()=>{
      await api<DesktopSetup>('/api/desktop/setup',null,{method:'POST',body:{mode:'blank'},timeoutMs:15000});
      await load(true);
    }}/>;
  if (useFirebase&&authReady&&!user) return <WebEntry theme={theme} onToggleTheme={toggleTheme} onSignIn={signIn}/>;
  const currentWorkspaceReady=snapshotReady&&loadedUserRef.current===(user?.uid||'local');
  if (!authReady||(!currentWorkspaceReady&&(loading||!snapshotIssue))) {
    return <AulenoStartup status="Loading your workspace…"/>;
  }
  if (!currentWorkspaceReady&&snapshotIssue) {
    const accountIssue=snapshotIssue.kind==='auth'||snapshotIssue.kind==='access';
    const disconnected=!desktopBuild&&!online;
    const label=disconnected||snapshotIssue.kind==='connection'?'Connection interrupted':accountIssue?'Sign-in required':
      snapshotIssue.kind==='service'?'Service unavailable':'Startup · Initialization';
    return <WorkspaceRecovery theme={theme} label={label}
      title={disconnected?'You’re offline.':snapshotIssue.title}
      detail={disconnected?'Reconnect to the internet, then retry loading your workspace.':snapshotIssue.description}
      scene={disconnected||snapshotIssue.kind==='connection'?'offline':'resource-unavailable'} diagnostics={snapshotIssue.diagnostics}>
      <button type="button" className="btn primary" onClick={()=>void load()}><RotateCcw size={16} aria-hidden="true"/> Retry loading</button>
      {online&&accountIssue&&useFirebase&&<button type="button" className="btn secondary" onClick={()=>void signOutUser()}>Sign out</button>}
    </WorkspaceRecovery>;
  }

  const pdfOpeningOverlay = pdfOpening && <PdfOpeningOverlay title={pdfOpening.title} status={pdfOpening.status} error={pdfOpening.message}
    requestId={pdfOpening.requestId} placement={pdf?(pdfSession.minimized?'dock':'reader'):'workspace'} onCancel={cancelPdfOpening}
    offline={pdfOpening.offline} progress={pdfOpening.progress}
    local={pdfOpening.fileId.startsWith('local:')} locating={relinking}
    onLocate={pdfOpening.canRelink?()=>void locatePdf(pdfOpening):undefined}
    onRetry={()=>previewPdf(pdfOpening.fileId,pdfOpening.title,pdfOpening.resourceId,pdfOpening.page,pdfOpening.context)}/>;

  return <><div inert={desktopChanging} data-immersive-focus={immersive||undefined} className={`app-shell workspace-ready ${theme==='dark'?'theme-dark':''}${sidebarResizing?' sidebar-is-resizing':''}`}>
    <FeedbackToasts messages={visibleFeedback(feedbackMessages,immersive)} dismiss={dismissFeedback}
      restoreFocus={()=>workspaceContent.current?.focus({preventScroll:true})}/>
    <aside className={'sidebar'+(sidebarCollapsed?' is-collapsed':'')} style={sidebarWidth===null?undefined:{'--sidebar-user-width':`${sidebarWidth}px`} as CSSProperties}>
      <div className="sidebar-header">
        <div className="brand"><AulenoMark/><div className="sidebar-brand-copy"><strong>{aulenoBrand.name}</strong></div></div>
        <button type="button" className="sidebar-collapse-button" aria-label={sidebarCollapsed?'Expand sidebar':'Collapse sidebar'} title={sidebarCollapsed?'Expand sidebar':'Collapse sidebar'} aria-expanded={!sidebarCollapsed} onClick={toggleSidebar}>{sidebarCollapsed?<PanelLeftOpen size={19}/>:<PanelLeftClose size={19}/>}</button>
      </div>
      <div className="nav-label">MY WORKSPACE</div>
      <nav className="side-nav" aria-label="Main navigation">{tabs.map(t=><button key={t.id} type="button" title={sidebarCollapsed?t.label:undefined} aria-label={t.id==='tasks'&&openTasks.length>0?`${t.label}, ${openTasks.length} incomplete tasks`:t.label} onClick={()=>navigate(t.id)} disabled={desktopChanging} className={'nav-btn '+(tab===t.id?'current':'')} aria-current={tab===t.id?"page":undefined}><t.icon size={18}/><span className="nav-text">{t.label}</span>{t.id==='tasks'&&openTasks.length>0&&<span className="nav-count" title={`${openTasks.length} incomplete tasks`} aria-hidden="true">{openTasks.length}</span>}</button>)}</nav>
      <div className="sidebar-spacer"/>
      <div className="sidebar-bottom">
        <div className="sidebar-profile">
          <span className="sidebar-profile-avatar" aria-hidden="true">{profileInitials}</span>
          <ProfileName name={profileName}/>
        </div>
        <div className="sidebar-footer-row">
          <span className="sidebar-account"><span className="live-dot" aria-hidden="true"/>{useFirebase?'Private workspace':desktopBuild?desktopSetup?.workspace==='sample'?'Sample workspace':'Local workspace':'Local development'}</span>
          {useFirebase&&<button type="button" className="sidebar-signout" title="Sign out" aria-label={`Sign out of ${aulenoBrand.name}`} onClick={()=>void signOutUser()}><LogOut size={15}/><span className="sidebar-signout-label">Sign out</span></button>}
        </div>
      </div>
      {!sidebarCollapsed&&<div className="sidebar-resize-handle" role="separator" aria-label="Resize sidebar" aria-orientation="vertical" aria-valuemin={205} aria-valuemax={340} aria-valuenow={sidebarWidth??252} aria-valuetext={sidebarWidth===null?"Default width":`${sidebarWidth} pixels`} tabIndex={0} title="Drag to resize sidebar · double-click to reset" onPointerDown={onSidebarPointerDown} onPointerMove={onSidebarPointerMove} onPointerUp={onSidebarPointerEnd} onPointerCancel={onSidebarPointerEnd} onLostPointerCapture={()=>{sidebarDragRef.current=null;setSidebarResizing(false);}} onKeyDown={onSidebarResizeKey} onDoubleClick={()=>saveSidebarWidth(null)}/>}
    </aside>
    <div className="main-area" data-page={tab}>
      <header className="topbar workspace-toolbar"><div className="mobile-topbar-brand"><AulenoMark size={19} plain/><span className="mobile-brand-wordmark">{aulenoBrand.name}</span></div><div className="breadcrumb"><Sparkles size={16} aria-hidden="true"/> {aulenoBrand.name.toUpperCase()} <span>/</span> <strong>{pageNames[tab]}</strong></div><div className="topbar-right">
          <span className="topbar-datetime"><span className="topbar-date-section"><CalendarDays size={15} aria-hidden="true"/>{dateLabel}</span><span className="topbar-datetime-divider" aria-hidden="true"/><span title="Your local time (24-hour clock)" aria-label={`Local time ${timeLabel}`}><Clock3 size={15} aria-hidden="true"/><time dateTime={clockReady?new Date(now*1000).toISOString():undefined}>{timeLabel}</time></span></span>
          <div className="topbar-focus-wrap" ref={quickFocusRef}>
            {active?<>
              <button type="button" className="topbar-focus-session" aria-expanded={quickFocusOpen} aria-controls="active-focus-menu" onClick={()=>setQuickFocusOpen(value=>!value)} title="Manage focus session" aria-label={`${active.status==='paused'?'Paused':'Running'} focus session; manage session`}>
                <span className={'topbar-focus-dot'+(active.status==='paused'?' paused':'')}/>
                <span>{active.status==='paused'?'Paused':'Focus'} · <FocusElapsed session={active} anchor={focusClock}/></span>
                <ChevronDown size={15} aria-hidden="true"/>
              </button>
              {quickFocusOpen&&<div id="active-focus-menu" className="active-focus-menu" role="group" aria-label="Focus session controls">
                <button type="button" disabled={focusBusy} onClick={()=>{setQuickFocusOpen(false);sessionAction(active.status==='running'?'pause':'resume');}}>
                  {active.status==='running'?<Pause size={16}/>:<Play size={16}/>} {active.status==='running'?'Pause session':'Resume session'}
                </button>
                <button type="button" disabled={focusBusy} onClick={()=>{setQuickFocusOpen(false);reviewFinish();}}><Square size={15}/> End session</button>
              </div>}
            </>:<>
              <button type="button" className="topbar-quick-focus" aria-expanded={quickFocusOpen} aria-controls="quick-focus-menu" onClick={()=>setQuickFocusOpen(value=>!value)} disabled={busy||focusBusy||!snapshotReady}>
                <Timer size={16}/> Quick focus <ChevronDown size={14}/>
              </button>
              {quickFocusOpen&&<div className="quick-focus-menu" id="quick-focus-menu" role="group" aria-label="Quick focus setup">
                <div className="quick-focus-menu-heading"><Timer size={17}/><strong>Start a focus session</strong></div>
                <label>Focus duration
                  <select value={quickFocusMode} onChange={e=>setQuickFocusMode(e.target.value as typeof quickFocusMode)}>
                    <option value="25">Pomodoro · 25 min</option><option value="50">Focus · 50 min</option><option value="90">Deep work · 90 min</option><option value="free">Stopwatch</option>
                  </select>
                </label>
                <label>Course (optional)
                  <select value={quickFocusCourse} onChange={e=>{setQuickFocusCourse(e.target.value);setQuickFocusItem('');}}>
                    <option value="">Personal / general</option>
                    {data.courses.filter(c=>!c.archived).map(c=><option key={c.id} value={c.id}>{c.code} · {c.title}</option>)}
                  </select>
                </label>
                <label>Task (optional)
                  <select value={quickFocusItem} onChange={e=>setQuickFocusItem(e.target.value)}>
                    <option value="">No linked task</option>
                    {focusTasksForContext(data.items,quickFocusCourse).map(item=><option key={item.id} value={item.id}>{focusTaskLabel(item)}</option>)}
                  </select>
                </label>
                <button type="button" className="btn primary quick-focus-start" disabled={busy||focusBusy} onClick={()=>void startQuickFocus()}><Play size={15}/> Start focus</button>
                <p>Timed sessions end manually.</p>
              </div>}
            </>}
          </div>
          <button className="topbar-theme" disabled={loading||refreshing||busy} aria-label="Refresh study data" title="Refresh study data" onClick={()=>void load()}>{loading||refreshing?<LoaderCircle size={17} className="spin"/>:<RotateCcw size={17}/>}</button>
          <button className="topbar-theme" aria-label={theme==='light'?'Switch to dark theme':'Switch to light theme'} title={theme==='light'?'Dark theme':'Light theme'} onClick={toggleTheme}>{theme==='light'?<Moon size={17}/>:<Sun size={17}/>}</button>
        </div></header>
      {snapshotReady&&!immersive&&<WorkspaceEnvironment tab={tab} theme={theme}/>}
      <main ref={workspaceContent} tabIndex={-1} className={'page-content'+(tab==='today'?' dashboard-page':tab==='library'?' resources-page-content':'')}>
        {!online&&!immersive&&<RecoveryNotice icon="offline" scene="offline" title="You’re offline." detail="Showing the last loaded workspace. Reconnect to refresh your study data."/>}
        {online&&snapshotIssue&&!immersive&&<RecoveryNotice icon="error" scene="resource-unavailable" title={snapshotIssue.title}
          detail="Your last loaded data is still displayed.">
          <button type="button" className="text-button" disabled={refreshing} onClick={()=>{workspaceContent.current?.focus({preventScroll:true});void load(true);}}>{refreshing?'Retrying…':'Retry loading'}</button>
          <button type="button" className="icon-btn" aria-label="Dismiss workspace refresh message" onClick={()=>{workspaceContent.current?.focus({preventScroll:true});setSnapshotIssue(null);}}><X size={15} aria-hidden="true"/></button>
        </RecoveryNotice>}
        {error&&<div className="alert" role="alert"><span>{error}</span><button onClick={()=>setError('')} aria-label="Dismiss error"><X size={17}/></button></div>}
          {tab==='today'&&<div className="dashboard-home">
            <div className="dashboard-intro">
              <span className="eyebrow">{dateLabel}</span>
              <h1>{hello}{firstName?`, ${firstName}`:''}.</h1>
              <p>Here’s your study plan and progress for today.</p>
            </div>
            <div className="home-layout">
              <div className="home-stats-grid workspace-metrics-over-art" aria-label="Study overview">
                <WorkspaceMetric className="home-stat" icon={ListTodo} tone="planned" label="Planned today" value={workSummary.plannedToday}/>
                <WorkspaceMetric className="home-stat" icon={AlertTriangle} tone="missed" label="Missed plans" value={workSummary.missed}/>
                <WorkspaceMetric className="home-stat" icon={CalendarDays} tone="deadline" label="Upcoming deadlines" value={workSummary.upcoming}/>
                {workSummary.overdue>0&&<WorkspaceMetric className="home-stat" icon={AlertTriangle} tone="overdue" label="Overdue deadlines" value={workSummary.overdue}/>}
                <WorkspaceMetric className="home-stat" icon={BarChart3} label="Focus this week"
                  value={shortHomeFocusDuration(weekSeconds) ?? <ProgressValue value={weekSeconds/3600} decimals={1} suffix=" h"/>}/>
              </div>
              <div className="home-main-column">
                <section className="home-panel home-course-panel" aria-labelledby="home-courses-title">
                  <div className="home-panel-heading"><div className="home-heading-icon"><BookOpen size={21}/></div><div><h2 id="home-courses-title">Today’s study courses</h2></div><span className="home-count-pill">{studyGroups.length} {studyGroups.length===1?'course':'courses'}</span></div>
                  {studyGroups.length?<>
                    <div className={`home-course-grid course-count-${Math.min(studyGroups.length,3)}`} ref={courseScrollerRef} onScroll={syncCourseScroll} role="region" aria-label="Today’s study course cards" tabIndex={0}>
                      {studyGroups.map(group=>{
                        const weekLabel=group.weekNumbers.length===1?`Week ${group.weekNumbers[0]}`:group.weekNumbers.length?`Weeks ${group.weekNumbers.join(', ')}`:'Course tasks';
                        const doneCount=visibleCourseDoneCount(group.doneCount,group.activityCount,group.tasks,completingIds,completedItemIds);
                        const progress=group.activityCount?Math.round(100*doneCount/group.activityCount):0;
                        const todayCount=group.todayCount;
                        const primaryWeek=group.weekNumbers.length===1?group.weekNumbers[0]:null;
                        const weekTopic=primaryWeek!=null?data.weeks.find(w=>w.course_id===group.course.id&&w.number===primaryWeek)?.title:null;
                        const status = summarizeWork(group.tasks,today);
                        return <div key={group.course.id} className="home-course-tile">
                          <div className="home-course-cover"><img alt="" decoding="async" loading="lazy" src={/deep learning/i.test(group.course.title)?"/brand/final/cover-deep-learning.webp":"/brand/final/cover-machine-learning.webp"}/>
                            {(status.overdue>0||status.missed>0)&&<div className="home-cover-statuses">
                              {status.overdue>0&&<span className="home-cover-status semantic-status" data-tone="overdue">{status.overdue} overdue</span>}
                              {status.missed>0&&<span className="home-cover-status semantic-status" data-tone="missed">{status.missed} missed</span>}
                            </div>}
                          </div>
                          <div className="home-course-heading"><div className="home-course-title"><h3>{group.course.code} · {group.course.title}</h3><span>{weekLabel}</span></div></div>
                          <div className="home-course-overview">
                            {weekTopic&&<p className="home-course-topic" title={weekTopic}>{weekTopic}</p>}
                            {(doneCount===group.activityCount||todayCount>0)&&
                              <span className="home-course-workload">{doneCount===group.activityCount?'All caught up':`${todayCount} today`}</span>}
                          </div>
                          <div className="home-course-progress"><span>{todayCount>0?"Today’s progress":"Catch-up progress"} · {doneCount}/{group.activityCount} complete <b><ProgressValue value={progress}/></b></span><ProgressTrack className="home-progress-track" identity={group.course.id} label={`${group.course.title} ${todayCount>0?"today’s":"catch-up"} activity progress`} value={progress}/></div>
                          <div className="home-course-actions"><button className="home-open-course" onClick={()=>openCourse(group.course.id)}>Open course <ArrowRight size={16}/></button><CourseActionsMenu courseId={group.course.id} courseTitle={group.course.title} onViewTasks={()=>openCourse(group.course.id,undefined,undefined,'tasks')} onFocus={()=>focusOnCourse(group.course.id)} onLibrary={()=>openCourse(group.course.id,undefined,undefined,'course-library')}/></div>
                        </div>;
                      })}
                    </div>
                    {courseOverflow&&<div className="home-course-pagination" aria-label="Browse courses"><span aria-live="polite">{Math.min(courseScrollIndex+1,studyGroups.length)}{visibleCourseCards>1 && `–${Math.min(courseScrollIndex+visibleCourseCards,studyGroups.length)}`} of {studyGroups.length} courses</span><div><button type="button" aria-label="Previous course cards" onClick={()=>scrollCourses(-1)} disabled={courseScrollIndex===0}><ArrowLeft size={16}/></button><button type="button" aria-label="Next course cards" onClick={()=>scrollCourses(1)} disabled={!canScrollNextCourse}><ArrowRight size={16}/></button></div></div>}
                  </>:needsStudySetup?
                    <IllustratedEmptyState compact scene="empty-courses" title="Set up your study workspace"
                      detail="Create a semester and add courses to see your study plan here."
                      actionLabel="Open Study" onAction={()=>navigate('courses')}
                      secondaryLabel="Add task" onSecondary={()=>{setTaskForm(true);setTab('tasks');}}/>:
                    <IllustratedEmptyState compact scene="empty-activities" title="Your day is clear"
                      detail="No course work scheduled today." actionLabel="Add task" onAction={()=>{setTaskForm(true);setTab('tasks');}}
                      secondaryLabel="Open calendar" onSecondary={()=>openCalendarDate(today)}/>}
                </section>
                <section className="home-panel home-priorities" aria-labelledby="home-priorities-title">
                  <div className="home-panel-heading"><div className="home-heading-icon"><CheckCircle2 size={21}/></div><div><h2 id="home-priorities-title">Today’s priorities</h2></div><div className="home-priority-filters" aria-label="Filter priorities">{(['all','course','personal'] as const).map(filter=><button key={filter} onClick={()=>setPriorityFilter(filter)} className={priorityFilter===filter?'active':''} aria-pressed={priorityFilter===filter}>{filter==='all'?'All':filter==='course'?'Course':'Personal'}</button>)}</div></div>
                  {filteredPriorities.length?<div className="home-priority-list">{filteredPriorities.slice(0,6).map(i=>{
                    const status=activityStatus(i,today);
                    const reference=activityReference(i);
                    return <div key={i.id} className={'home-priority-row task-completion-row'+(status==='overdue'?' overdue':'')+(completingIds.has(i.id)?' is-completing':'')+(exitingIds.has(i.id)?' is-exiting':'')}>
                      <input type="checkbox" aria-label={`Complete ${i.title}`} disabled={busy||pendingItems.has(i.id)||completingIds.has(i.id)} className="task-completion-check" checked={i.done||completingIds.has(i.id)} onChange={()=>toggle(i)}/>
                      <ActivityIcon kind={i.kind} examQuestions={i.kind==='questions'&&/\bexam\b/i.test(i.title)}/>
                      <button type="button" className="home-priority-info" aria-label={`Open ${i.title}`} onClick={()=>openDeadlineDestination(i)}>
                        <strong>{i.title}</strong>
                        <small>{i.course_id?(data.courses.find(c=>c.id===i.course_id)?.code||'Course'):'Personal'}{i.week_number?` · Week ${i.week_number}`:''}{reference?` · ${reference}`:''}{i.planned_date?` · Planned ${shortStudyDate(i.planned_date)}`:''}</small>
                      </button>
                      {(status==='overdue'||status==='past-plan')&&<span className={'home-priority-tag '+status}>{activityStatusLabel(status)}</span>}
                      {i.due_date&&<span className="home-priority-deadline" data-tone={i.due_date<today?'overdue':'deadline'}>Due {shortStudyDate(i.due_date)}</span>}
                      {activityResources(i,data.resources).length>0&&<button className="home-row-action" aria-label={`Open resource for ${i.title}`} disabled={busy} onClick={()=>openTaskResource(i)} title="Open linked resource"><BookOpen size={16}/></button>}
                      <button className="home-row-action" aria-label={`Focus on ${i.title}`} disabled={busy} onClick={()=>startFrom(i)} title="Focus on task"><Play size={15}/></button>
                    </div>;
                  })}</div>:completedPriorities.length?<div className="home-list-empty"><CheckCircle2 size={19}/> All priorities completed!</div>:studyGroups.length&&priorityFilter==='all'?<IllustratedEmptyState compact scene="empty-activities" title="All caught up" detail="No priorities scheduled for today." actionLabel="Add task" onAction={()=>{setTaskForm(true);setTab('tasks');}}/>:<div className="home-list-empty"><CheckCircle2 size={19}/> {priorityFilter==='all'?'No priorities for today.':`No ${priorityFilter} priorities for today.`}</div>}
                  {openTasks.length>0&&<button className="home-panel-link home-list-footer" onClick={()=>navigate('tasks')}>View all tasks <ArrowRight size={14}/></button>}
                  {completedPriorities.length>0&&<details className="home-completed-priorities" key={today+'-'+priorityFilter}>
                    <summary><ChevronDown size={16}/><CheckCircle2 size={17}/> Completed today ({completedPriorities.length})</summary>
                    <div className="home-priority-list">{completedPriorities.map(i=><div className="home-priority-row home-priority-completed" key={i.id}>
                      <input type="checkbox" className="task-completion-check" checked aria-label={`Undo completion of ${i.title}`} disabled={busy||pendingItems.has(i.id)||completingIds.has(i.id)} onChange={()=>toggle(i)}/>
                      <button type="button" className="home-priority-info" onClick={()=>openDeadlineDestination(i)}><strong>{i.title}</strong><small>{i.course_id?(data.courses.find(c=>c.id===i.course_id)?.code||'Course'):'Personal'}{i.week_number?` · Week ${i.week_number}`:''}{activityReference(i)?` · ${activityReference(i)}`:''}</small></button>
                      <CheckCircle2 size={17} className="home-completed-icon" aria-hidden="true"/>
                    </div>)}</div>
                  </details>}

                </section>
              </div>
              <div className="home-side-column">
                {upcomingExams(data.courses,today).length>0&&<section className="home-panel home-exams" aria-labelledby="home-exams-title"><div className="home-widget-heading"><span className="home-heading-icon"><GraduationCap size={20}/></span><h2 id="home-exams-title">Upcoming exams</h2></div>{upcomingExams(data.courses,today).map(c=><button className="home-deadline" key={c.id} onClick={()=>openCourse(c.id,undefined,undefined,'exam')}><span className="home-exam-icon" aria-hidden="true"><GraduationCap size={16}/></span><span className="home-deadline-info"><strong>{c.title}</strong><small>{c.code} · {formatDate(c.exam_date)}{c.exam_time?` · ${c.exam_time.slice(0,5)}`:''}</small></span><span className="home-days-away">{examCountdown(c.exam_date!,today)}</span></button>)}</section>}
                {upcoming.length>0&&<section className="home-panel home-deadlines" aria-labelledby="home-deadlines-title"><div className="home-widget-heading"><span className="home-heading-icon"><CalendarDays size={20}/></span><h2 id="home-deadlines-title">Upcoming deadlines</h2><button className="home-panel-link" onClick={showUpcomingTasks}>View all <ArrowRight size={14}/></button></div>{upcoming.slice(0,3).map(i=><button className="home-deadline" key={i.id} onClick={()=>openDeadlineDestination(i)}><span className="home-deadline-date"><strong>{i.due_date!.slice(8,10)}</strong>{new Intl.DateTimeFormat('en-GB',{month:'short'}).format(new Date(i.due_date!+'T12:00:00'))}</span><span className="home-deadline-info"><strong>{i.title}</strong><small>{data.courses.find(c=>c.id===i.course_id)?.code||'Personal'}{i.week_number?` · Week ${i.week_number}`:''}</small></span><span className="home-days-away">{nextDeadlineDays(today,i.due_date!)===0?'Today':`${nextDeadlineDays(today,i.due_date!)}d`}</span></button>)}</section>}
                <section className="home-panel home-week-strip" aria-labelledby="home-calendar-title"><div className="home-widget-heading"><span className="home-heading-icon"><CalendarDays size={20}/></span><h2 id="home-calendar-title">Next 7 days</h2><button className="home-panel-link" onClick={()=>openCalendarDate(homeSelectedDate||today)}>Full calendar <ArrowRight size={14}/></button></div><div className="home-day-grid">{calendarDays.map((day,index)=><button key={day.date} className={'home-day'+(index===0?' current':'')+(homeSelectedDate===day.date?' selected':'')} aria-label={`Show ${day.weekday} ${day.day} tasks inline${day.count?`, ${day.count} scheduled items`:''}`} aria-pressed={homeSelectedDate===day.date} aria-controls={homeSelectedDate?'home-day-agenda':undefined} title={`${day.count} planned/due items`} onClick={()=>toggleHomeAgenda(day.date)}><span>{day.weekday}</span><strong>{day.day}</strong><span className={'home-day-dot'+(day.count?' has-work':'')}/></button>)}</div>{homeSelectedDate&&<div id="home-day-agenda" className="home-inline-agenda"><div className="home-inline-agenda-header"><div><strong>{new Intl.DateTimeFormat('en-GB',{weekday:'long',day:'numeric',month:'short'}).format(new Date(homeSelectedDate+'T12:00:00'))}</strong><span>{homeAgenda.length} {homeAgenda.length===1?'item':'items'}</span></div><button type="button" aria-label="Close day details" className="home-agenda-close" onClick={()=>setHomeSelectedDate(null)}><X size={16}/></button></div>{homeAgenda.length?<div className="home-inline-agenda-list">{homeAgenda.slice(0,5).map(({item,reason})=><div className={'home-inline-agenda-item task-completion-row'+(completingIds.has(item.id)?' is-completing':'')+(exitingIds.has(item.id)?' is-exiting':'')} key={item.id}><input type="checkbox" checked={item.done||completingIds.has(item.id)} disabled={busy||pendingItems.has(item.id)||completingIds.has(item.id)} className="task-completion-check" aria-label={`Complete ${item.title}`} onChange={()=>toggle(item)}/><button type="button" className="home-agenda-item-main" onClick={()=>openDeadlineDestination(item)}><strong>{item.title}</strong><small>{data.courses.find(c=>c.id===item.course_id)?.code||'Personal'}{item.week_number?` · Week ${item.week_number}`:''} · {reason==='planned-and-due'?'Planned & due':reason==='planned'?'Planned':'Due'}</small></button><ArrowRight size={15} aria-hidden="true"/></div>)}{homeAgenda.length>5&&<p className="home-agenda-more">+{homeAgenda.length-5} additional items</p>}</div>:<p className="home-side-empty">No tasks planned or due on this day.</p>}<button type="button" className="home-panel-link home-agenda-full" onClick={()=>openCalendarDate(homeSelectedDate)}>Open full day <ArrowRight size={14}/></button></div>}</section>
              </div>
            </div>
          </div>}

          {tab==='courses'&&<CoursePlanner data={data.items===presentedItems?data:{...data,items:presentedItems}} progressItems={data.items} user={user} busy={busy} pendingItems={pendingItems} completingIds={completingIds} exitingIds={exitingIds}
            courseId={courseId} weekNumber={weekNumber} landingItem={courseLandingItem} sectionJump={courseSectionJump} selectCourse={rememberCourse} selectWeek={rememberWeek}
            run={act} toggleItem={toggle} focusOn={startFrom} preparePractice={prepareExamPractice}
            activeFocus={!!active} focusBusy={focusBusy} openFocus={()=>setTab('focus')}
            openResource={openStudyResource}
            openDrive={(id,week,kind,scope,paperId)=>{if(desktopBuild){goToLocalPdfs({courseId:id,weekNumber:scope==='week'?week:undefined,kind,examPaperId:paperId});return;}linkIntentRef.current={courseId:id,week,kind,scope,paperId};setSelectedPdfId(null);setLinkCourse(id);setLinkWeek(week);setLinkScope(scope);setLinkKind(kind);setLinkItem('');setLinkPaper(paperId||'');clearBulk();setTab('library');}}
          />}

          {tab==='tasks'&&<TasksPlanner items={tasks} resources={data.resources} courses={data.courses} user={user} busy={busy} pendingItems={pendingItems} completingIds={completingIds} exitingIds={exitingIds}
            run={act} onToggle={toggle} onFocus={startFrom} onOpenResource={openTaskResource} createOpen={taskForm} setCreateOpen={setTaskForm}
            initialTaskMode={taskLandingMode} taskJump={taskJump} onTaskJumpHandled={()=>setTaskJump(null)}/>}

          {tab==='calendar'&&<TasksPlanner items={tasks} resources={data.resources} courses={data.courses} user={user} busy={busy} pendingItems={pendingItems} completingIds={completingIds} exitingIds={exitingIds}
            run={act} onToggle={toggle} onFocus={startFrom} onOpenResource={openTaskResource} createOpen={taskForm} setCreateOpen={setTaskForm}
            calendarOnly calendarJump={calendarJump} onOpenExam={id=>openCourse(id,undefined,undefined,'exam')}/>}

          {tab==='focus'&&<section className="premium-focus" aria-label={immersive?'Immersive Focus':'Deep Work'}>
            {immersive&&<EnvironmentArtwork scene="focus" theme={theme} compact className="immersive-focus-art" priority/>}
            {immersive&&<header className="immersive-focus-header"><div><AulenoMark plain/><strong>{aulenoBrand.name}</strong></div>
              <button ref={immersiveExit} type="button" className="btn secondary" onClick={()=>setFocusImmersive(false)}>Exit immersive</button>
            </header>}
            <div className="page-heading premium-focus-heading">
              <div><span className="eyebrow">A calm space for focused learning</span><h1>Deep Work</h1><p>Set a focus target or track your study time.</p></div>
              <div className="focus-heading-actions"><button type="button" className="btn secondary small" aria-label="Animate focus timer"
                aria-pressed={focusMotion&&!reducedFocusMotion} disabled={reducedFocusMotion}
                title={reducedFocusMotion?'Reduced motion is enabled in your system settings':undefined}
                onClick={()=>{const enabled=!focusMotion;setFocusMotion(enabled);window.localStorage.setItem('studyhub-focus-motion',enabled?'on':'off');}}>
                Motion {focusMotion&&!reducedFocusMotion?'on':'off'}
              </button><button ref={immersiveButton} type="button" className="btn primary small" onClick={()=>setFocusImmersive(true)}>Immersive focus</button></div>
            </div>
            <div className="focus-layout"><Card className="focus-card">
              <div className="focus-session-heading"><div><span className="eyebrow">{practiceMode&&!active?'Exam practice · '+(practiceMode==='free'?'Stopwatch':practiceMode+' min'):'YOUR FOCUS SESSION'}</span><h2>Make time for what matters.</h2></div>
                <span className="semantic-status" data-tone={active?.status==='paused'?'missed':'deadline'}>
                  {active?.status!=='paused'&&<span className="live-dot" aria-hidden="true"/>}
                  {active?(active.status==='paused'?'Paused':'Focusing'):'Ready'}
                </span>
              </div>
              <div className="focus-session-prelude">
                <div className="focus-setup-controls" inert={!!active}>
                  <div className="focus-settings">
                    <FormRow label="Course (optional)"><select value={focusCourse} onChange={e=>{setFocusCourse(e.target.value);setFocusItem('');setPracticeMode(null);}}><option value="">General / personal</option>{data.courses.filter(c=>!c.archived).map(c=><option key={c.id} value={c.id}>{c.code} · {c.title}</option>)}</select></FormRow>
                    <FormRow label="Focus task (optional)"><select value={focusItem} onChange={e=>{setFocusItem(e.target.value);setPracticeMode(null);}}><option value="">No linked task</option>{focusTasksForContext(data.items,focusCourse,focusItem).map(i=><option key={i.id} value={i.id}>{focusTaskLabel(i)}</option>)}</select></FormRow>
                  </div>
                  <div className="focus-modes" role="group" aria-label="Focus duration">
                    {(['25','50','90','free'] as const).map(m=><button key={m} className={preparedFocusMode===m?'current':''} aria-pressed={preparedFocusMode===m} onClick={()=>{setFocusMode(m);setPracticeMode(practiceMode?m:null);}}>{m==='free'?'Stopwatch':`${m} min`}</button>)}
                  </div>
                </div>
                {(active||immersive)&&<div className="focus-active-summary">
                  <div className="focus-context"><strong title={active?activeFocusLabel:undefined}>{active?activeFocusLabel:'Ready to focus'}</strong></div>
                  {active&&<div className="focus-target-summary">{active.mode==='free'?'Stopwatch session':`${active.mode}-minute target`}</div>}
                </div>}
              </div>
              {active?<FocusDial session={active} anchor={focusClock} motion={focusMotion}/>:<FocusFace
                label={preparedFocusMode==='free'?'Stopwatch':'Focus target'}
                time={formatFocusDialTime(preparedFocusMode==='free'?0:Number(preparedFocusMode)*60)} detail="Ready when you are"/>}
              {active?<div className="focus-buttons"><button className="btn secondary" onClick={()=>sessionAction(active.status==='running'?'pause':'resume')} disabled={focusBusy}>{active.status==='running'?<Pause size={17}/>:<Play size={17}/>} {active.status==='running'?'Pause':'Resume'}</button><button className="btn primary" disabled={focusBusy} onClick={reviewFinish}><Square size={15}/> Finish & review</button></div>
                :<button className="btn primary focus-start" disabled={busy||focusBusy} onClick={beginFocus}><Play size={18}/> Start focusing</button>}
              <p className="focus-tip">{active?.status==='paused'?'Paused time is excluded from your focus total.':active?'Keep this session open or return when you are ready to review it.':'Timed sessions end manually. Pause or review a session whenever you need.'}</p>
            </Card><div className="stack">
              <Card><SectionTitle title="Your focus statistics" icon={BarChart3}/>
                <div className="focus-stat focus-week-stat"><span>This week</span><strong>{formatFocusDuration(weekSeconds)}</strong></div>
                <div className="focus-stat"><span>All time</span><strong>{formatFocusDuration(totalSeconds)}</strong></div>
                <div className="focus-stat"><span>Completed sessions</span><strong>{data.focus_stats?.completed_sessions ?? data.sessions.filter(s=>s.status==='finished'&&(s.focus_seconds||0)>0).length}</strong></div>
              </Card>
              <Card className="focus-week-goal auleno-feature"><SectionTitle title="Weekly focus goal" icon={Target} aside={<div className="focus-goal-aside"><button className="icon-btn" type="button" aria-label={editingFocusGoal?'Done editing weekly goal':'Edit weekly focus goal'} aria-expanded={editingFocusGoal} onClick={()=>setEditingFocusGoal(v=>!v)}>{editingFocusGoal?<Check size={16}/>:<Pencil size={16}/>}</button></div>}/>
                <div className="focus-goal-progress-copy"><strong>{formatFocusDuration(weekSeconds)}</strong><span> / {weeklyGoal}h target</span></div>
                <ProgressTrack className="home-progress-track" label="Weekly focus goal progress" value={weekPct} identity="focus-weekly-goal"/>
                <div className="focus-week-goal-footer"><span><ProgressValue value={weekPct}/> of your weekly goal</span><span>This week</span></div>
                {editingFocusGoal&&<div className="focus-goal-editor"><label>Target <input type="number" min={1} max={80} aria-label="Weekly focus target in hours" value={weeklyGoal} onChange={e=>{const n=Math.max(1,Math.min(80,Number(e.target.value)||1));setWeeklyGoal(n);localStorage.setItem('studyhub-focus-goal',String(n));}}/> hours/week</label><small>Saved on this device.</small></div>}
              </Card>
              <Card><SectionTitle title="Recent sessions" icon={Clock3}/>
                {data.sessions.filter(s=>s.status==='finished'&&(s.focus_seconds||0)>0).sort((a,b)=>(b.ended_at||0)-(a.ended_at||0)).slice(0,5).map(s=><div className="session-row" key={s.id}>
                  <span><Check size={15}/></span><div className="session-main"><strong>{data.items.find(i=>i.id===s.item_id)?.title||'Focus session'}</strong><small>{data.courses.find(c=>c.id===s.course_id)?`${data.courses.find(c=>c.id===s.course_id)?.code} · ${data.courses.find(c=>c.id===s.course_id)?.title} · `:''}{formatLocalDate(s.started_at*1000)}</small></div><b className="session-duration">{formatFocusDuration(s.focus_seconds||0)}</b>
                </div>)}
                {!data.sessions.some(s=>s.status==='finished'&&(s.focus_seconds||0)>0)&&<div className="focus-history-empty">
                  <AulenoIllustration scene="history-empty"/><h4>No focus sessions yet</h4><p className="muted">Your finished sessions will appear here.</p>
                </div>}
              </Card>
            </div></div>
          </section>}

          {tab==='settings'&&desktopBuild&&desktopSetup&&<DesktopSettings setup={desktopSetup}
            busy={busy||focusBusy||desktopUploading||desktopChanging||relinking||pendingItems.size>0}
            onSwitch={openDesktopWorkspace}
            onMove={()=>changeDesktopWorkspace(moveDesktopWorkspace,true)}/>}
          {tab==='library'&&desktopBuild&&desktopSetup&&<DesktopLibrary sources={desktopSources}
            key={JSON.stringify(desktopDestination)} courses={data.courses}
            resources={data.resources} destination={desktopDestination} busy={busy||desktopUploading||pendingItems.size>0}
            canDrop={!pdfOpening&&!pdfPickerOpen&&(!pdf||pdfSession.minimized)&&!desktopChanging}
            run={act} onUpdated={()=>load(true)} onOpen={openStudyResource} onUploading={setDesktopUploading}/>}
          {tab==='library'&&!desktopBuild&&<ResourcesView>
            <div className="resources-layout">
              <div className="stack resources-list-column">
                <Card className="resources-source-card auleno-feature">
                  <SectionTitle title="Google Drive source" icon={Cloud} aside={driveStatusState==='ready'&&
                    <span className="resources-drive-status" data-connected={drive.connected}>
                      <span className="live-dot" aria-hidden="true"/>{drive.connected?'Connected privately':'Not connected'}
                    </span>}/>
                  <p className="resources-source-folder">{sourceFolder?`Goodnotes backup · ${sourceFolder.name}`:'Choose your Goodnotes backup folder'}</p>
                  {(driveStatusState==='idle'||driveStatusState==='loading')&&<p className="muted" role="status"><LoaderCircle size={15} className="spin"/> Checking Drive connection…</p>}
                  {driveStatusState==='error'&&<RecoveryNotice icon="error" scene="sync-paused"
                    title="Could not check the Drive connection." detail="Your PDF links remain in the library.">
                    <button type="button" className="text-button" onClick={()=>{workspaceContent.current?.focus({preventScroll:true});loadDriveStatus();}}>Retry connection</button>
                  </RecoveryNotice>}
                  {driveStatusState==='ready'&&(drive.connected?<>
                    <div className="resources-source-actions">
                      {sourceFolder&&<span className="resources-index-count"><FileText size={15} aria-hidden="true"/> {driveIndex.length} indexed PDFs · {driveIndex.filter(f=>f.links.length>0).length} linked</span>}
                      <div className="resources-source-buttons">
                        {sourceFolder&&<><button ref={driveSourceAction} className="btn secondary small" type="button" onClick={()=>setFoldersExpanded(v=>!v)} aria-expanded={foldersExpanded}>
                          <Folder size={15} aria-hidden="true"/>{foldersExpanded?'Hide Drive folders':'Browse Drive folders'}
                        </button>
                        <button className="btn primary small" disabled={scanBusy||busy} onClick={()=>void scanBackup()}>{scanBusy?<LoaderCircle size={14} className="spin"/>:<ScanSearch size={14}/>} {scanBusy?'Scanning…':'Scan PDFs'}</button></>}
                        <button className="text-button" disabled={busy||scanBusy} onClick={()=>{if(confirm('Disconnect Google Drive and erase the local folder index? Existing linked resources will remain.'))disconnectDrive();}}>Disconnect</button>
                      </div>
                    </div>
                    {!sourceFolder&&(driveIndexState==='idle'||driveIndexState==='loading')&&<p className="muted" role="status"><LoaderCircle size={15} className="spin"/> Loading indexed PDFs…</p>}
                    {!sourceFolder&&driveIndexState==='error'&&<p className="muted" role="alert">Could not load indexed PDFs. <button className="text-button" onClick={loadIndex}>Retry</button></p>}
                    {folderBrowserVisible&&<div className="resources-folder-browser">
                      <div className="folder-picker-heading">
                        <strong ref={driveFolderHeading} tabIndex={-1}>Browse Drive folders</strong>
                        <div className="folder-picker-header-actions">
                          <button type="button" className="btn secondary small" onClick={()=>bulkMode?clearBulk():setBulkMode(true)}>
                            {bulkMode?'Cancel selection':'Select files'}
                          </button>
                          {bulkMode&&<button type="button" className="btn secondary small"
                            disabled={!currentFolderLoaded||selectListedPdfs(bulkFiles,driveFiles)===bulkFiles}
                            onClick={()=>selectBulkVisible(driveFiles)}>Select visible (up to {bulkPdfLimit})</button>}
                          <button type="button" className="icon-btn" title="Refresh folder" aria-label="Refresh folder"
                            disabled={driveBusy} onClick={()=>void browseDrive(currentFolder.id)}><RotateCcw size={16} aria-hidden="true"/></button>
                        </div>
                      </div>
                      <div className="folder-path"><button onClick={()=>{if(currentFolder.id!=='root')changeFolder(folderPath.slice(0,1));}}>My Drive</button>{folderPath.slice(1).map(f=><span key={f.id}> / {f.name}</span>)}</div>
                      <div className="folder-picker-actions">{folderPath.length>1&&<button className="btn secondary small" onClick={backFolder}><ArrowLeft size={14}/> Back</button>}{currentFolder.id!=='root'&&<button className="btn secondary small" disabled={busy||scanBusy} onClick={selectBackupFolder}><FolderCheck size={14}/> Use this folder</button>}</div>
                      {driveBusy&&<p className="muted" role="status"><LoaderCircle size={15} className="spin"/> Loading Drive folders…</p>}
                      {driveFolderError&&<p className="muted" role="alert">{driveFolderError}</p>}
                      {currentFolderLoaded&&driveFiles.map(f=><div className="drive-row" key={f.id}>{bulkMode&&f.mimeType==='application/pdf'&&<input type="checkbox" aria-label={`Select ${f.name}`} className="task-completion-check" checked={bulkFiles.some(row=>row.id===f.id)} onChange={()=>toggleBulkFile(f)} disabled={bulkFiles.length>=bulkPdfLimit&&!bulkFiles.some(row=>row.id===f.id)}/>}<span className="resource-icon">{f.mimeType==='application/pdf'?<FileText size={18}/>:<Folder size={18}/>}</span><div className="task-content"><strong title={f.name}>{f.name}</strong><small>{f.mimeType==='application/pdf'?'PDF document':'Folder'}{f.modifiedTime?' · '+new Date(f.modifiedTime).toLocaleDateString():''}</small></div>{f.mimeType==='application/pdf'?<div className="resources-row-actions"><button className="btn secondary small" onClick={()=>previewPdf(f.id,f.name)} aria-label={`Preview ${f.name}`}><BookOpen size={15}/> Preview</button><button className="btn secondary small" onClick={()=>choosePdf(f)}>{bulkMode?'Select':resourceLinks.has(f.id)?'Details':'Link'}</button></div>:<button className="icon-btn" title="Open folder" onClick={()=>openFolder(f)}><ArrowRight size={17}/></button>}</div>)}
                      {currentFolderLoaded&&!driveBusy&&!driveFolderError&&driveFiles.length===0&&<p className="muted">No PDFs or subfolders here.</p>}
                      {currentFolderLoaded&&driveNext&&<button className="btn secondary full" disabled={driveBusy} onClick={()=>void browseDrive(currentFolder.id,driveNext)}>Load more</button>}
                    </div>}
                  </>:<>
                    <p className="muted compact">Use your existing Goodnotes PDF backup. Only file names and folder paths are indexed, not copied notes.</p>
                    <button ref={driveSourceAction} className="btn primary" disabled={!drive.configured||busy} onClick={connectDrive}><Cloud size={16}/> Connect my Drive</button>
                    {!drive.configured&&<div className="subtle-notice">Configure Google OAuth in the backend to connect your Drive.</div>}
                  </>)}
                </Card>
                {driveStatusState==='ready'&&!drive.connected&&<Card className="resources-index-card">
                  <SectionTitle title="Discovered backup PDFs" icon={ScanSearch}/>
                  <IllustratedEmptyState centered scene="empty-drive" title="Connect Drive to discover backups"
                    detail="Connect your account and choose your Goodnotes backup folder." actionLabel="Go to Drive connection"
                    onAction={drive.configured?findPdfsToLink:undefined}/>
                </Card>}
                {drive.connected&&sourceFolder&&<Card className="resources-index-card">
                  <SectionTitle title="Discovered backup PDFs" icon={ScanSearch} aside={<Badge>{driveIndex.length} indexed</Badge>}/>
                  <p className="muted compact">Suggestions are based on filenames. Review each course and week before linking.</p>
                  <div className="resources-index-toolbar"><button className="btn secondary small" aria-pressed={bulkMode} onClick={()=>bulkMode?clearBulk():setBulkMode(true)}>{bulkMode?'Cancel selection':'Select files'}</button>{bulkMode&&<button className="btn secondary small" disabled={selectListedPdfs(bulkFiles,listedIndexedPdfs)===bulkFiles} onClick={()=>selectBulkVisible(listedIndexedPdfs)}>Select visible (up to {bulkPdfLimit})</button>}
                    <label className="resources-search"><Search size={16} aria-hidden="true"/><input ref={discoverySearch} type="search" aria-label="Search indexed PDFs" placeholder="Search filenames or folders" value={indexSearch} onChange={e=>{setIndexSearch(e.target.value);setVisibleCount(30);}}/></label>
                    <label className="resources-filter-label">Show <select aria-label="Filter indexed PDFs" value={indexFilter} onChange={e=>{setIndexFilter(e.target.value as typeof indexFilter);setVisibleCount(30);}}><option value="unlinked">Unlinked</option><option value="suggested">Suggested</option><option value="linked">Linked</option><option value="all">All files</option></select></label>
                    <button className="icon-btn" aria-label="Refresh indexed PDFs" title="Refresh indexed PDFs" disabled={discoveryLoading} onClick={loadIndex}><RotateCcw size={16} aria-hidden="true"/></button>
                  </div>
                  {discoveryLoading?<div className="resources-discovery-loading" role="status">
                    <span><LoaderCircle size={15} className="spin" aria-hidden="true"/> {scanBusy?'Scanning Drive for PDFs…':'Loading indexed PDFs…'}</span>
                    <div aria-hidden="true"/><div aria-hidden="true"/>
                  </div>:driveIndexState==='error'?<p className="muted" role="alert">Could not load indexed PDFs. <button className="text-button" onClick={loadIndex}>Retry</button></p>:
                    indexedVisible.length>0?<><div className="resources-index-rows" role="region" tabIndex={0} aria-label="Discovered PDF files">
                    {listedIndexedPdfs.map(f=><div className={`resources-index-row${(bulkMode?bulkFiles.some(row=>row.id===f.id):selectedPdfId===f.id)?' selected':''}`} key={f.id}>
                      {bulkMode&&<input type="checkbox" aria-label={`Select ${f.name}`} className="task-completion-check" checked={bulkFiles.some(row=>row.id===f.id)} onChange={()=>toggleBulkFile(f)} disabled={bulkFiles.length>=bulkPdfLimit&&!bulkFiles.some(row=>row.id===f.id)}/>}<button type="button" className="resources-select-pdf" onClick={()=>choosePdf(f)} aria-pressed={bulkMode?bulkFiles.some(row=>row.id===f.id):selectedPdfId===f.id}>
                        <span className="resource-icon"><FileText size={18}/></span><span className="resources-file-content"><strong title={f.name}>{f.name}</strong><small title={f.path}>{f.path}{f.modifiedTime?` · Updated ${new Date(f.modifiedTime).toLocaleDateString()}`:''}</small>
                          {f.links.length>0?<span className="resources-suggestion-label">Linked</span>:f.suggestion?<span className="resources-suggestion-label"><Sparkles size={13}/> Suggested: {f.suggestion.course_code} · Week {f.suggestion.week_number} · {resourceKindLabels[f.suggestion.kind]}</span>:<span className="resources-suggestion-label needs-review">Needs manual matching</span>}
                        </span>
                      </button>
                      <div className="resources-row-actions">
                        <button type="button" className="btn secondary small" aria-label={`Preview ${f.name}`} onClick={()=>previewPdf(f.id,f.name)}><BookOpen size={15}/> Preview</button>
                        {!bulkMode&&<button type="button" className={`btn small ${f.links.length?'secondary':'primary'}`} aria-label={`${f.links.length?'Review':'Link'} ${f.name}`} onClick={()=>choosePdf(f)}><Link2 size={15} aria-hidden="true"/> {f.links.length?'Review':'Link'}</button>}
                      </div>
                    </div>)}
                  </div>
                  {indexedVisible.length>visibleCount&&<button className="btn secondary full" onClick={()=>setVisibleCount(n=>n+30)}>Show more ({indexedVisible.length-visibleCount} remaining)</button>}</>:
                    driveIndex.length===0?<IllustratedEmptyState centered scene="empty-drive" title="No backup PDFs yet" detail="Scan your Goodnotes folder to discover PDF files." actionLabel="Scan folder" onAction={()=>void scanBackup()} disabled={busy}/>:
                    <IllustratedEmptyState centered scene="empty-search" title={indexSearch.trim()?'No matching files':indexFilter==='unlinked'?'No unlinked PDFs':'No PDFs match this filter'}
                      detail="Search for another filename or show all indexed PDFs." actionLabel="Clear search and filters" onAction={clearDiscoveryFilters}/>}
                </Card>}
              </div>
              <div className={`resources-link-column${selectedPdf||bulkMode?'':' is-empty'}`} ref={linkPanelRef}><Card className="resources-link-card">
                <SectionTitle title={bulkMode?"Link multiple documents":"Link document"} icon={Link2}/>
                {bulkMode?<div className="resources-link-bulk">
                  <div className="resources-bulk-summary"><p role="status">{bulkFiles.length} / {bulkPdfLimit} selected</p>
                    <p className="muted">Choose PDFs in the folder or index and review their destinations.</p>
                  </div>
                  {bulkFiles.length>0&&<ul className="resources-bulk-files" aria-label="Selected PDFs">{bulkFiles.map(file=><li key={file.id}><FileText size={16} aria-hidden="true"/><span>{file.name}</span></li>)}</ul>}
                  <div className="resources-link-actions"><button className="btn secondary small" onClick={()=>setBulkFiles([])} disabled={!bulkFiles.length}>Clear</button><button className="btn primary small" disabled={!bulkFiles.length||busy} onClick={()=>setBulkReview(true)}>Review selected</button></div>
                </div>:!selectedPdf?<div className="resources-no-selection"><AulenoIllustration scene="empty-drive"/><h3>Select a PDF to link</h3>
                  <p>{drive.connected?'Choose a discovered PDF or browse your Drive folder. Review its course and week before confirming.':'Connect Google Drive to find PDFs and review where to link them.'}</p>
                </div>:<>
                  <div className="resources-selected-file"><FileText size={18}/><div><strong title={selectedPdf.name}>{selectedPdf.name}</strong><small>Selected PDF · {selectedIndexed?.path||'Drive folder'}</small></div><button className="icon-btn" aria-label="Clear selected PDF" onClick={()=>setSelectedPdfId(null)}><X size={16}/></button></div>
                    {resourceLinks.has(selectedPdf.id) ? <div className="subtle-notice">This PDF is already linked. Open it from its course resources or Exam Prep, or select another document.</div>:<>
                    {selectedPdfSuggestion&&<div className="resources-match-context"><Sparkles size={16}/><div><strong>Suggested: {selectedPdfSuggestion.course_code} · Week {selectedPdfSuggestion.week_number}</strong><small>{selectedPdfSuggestion.confidence} confidence · Review before linking</small></div></div>}
                    <div className="form-grid resources-link-fields"><ResourceAssignmentFields courses={data.courses} courseId={linkCourse}
                      week={linkScope==='week'?linkWeek:0} kind={linkKind}
                      onCourse={id=>{setLinkCourse(id);setLinkWeek(1);setLinkItem('');setLinkPaper('');}}
                      onWeek={week=>{setLinkScope(week?'week':'course');if(week)setLinkWeek(week);setLinkItem('');}}
                      onKind={kind=>{setLinkKind(kind);setLinkPaper('');}}/>
                    {linkScope==='week'&&!isExamResource(linkKind)&&<FormRow label="Attach to study item (optional)"><select value={linkItem} onChange={e=>setLinkItem(e.target.value)}><option value="">Entire week</option>{data.items.filter(i=>i.course_id===linkCourse&&i.week_number===linkWeek).map(i=><option key={i.id} value={i.id}>{i.title}</option>)}</select></FormRow>}
                    {linkKind==='exam_solution'&&<FormRow label="Corresponding question paper"><select value={linkPaper} onChange={e=>setLinkPaper(e.target.value)}><option value="">Link question paper later</option>{unavailableLinkPaper&&<option value={linkPaper} disabled>Selected paper unavailable</option>}{linkPaperOptions.map(r=><option key={r.id} value={r.id}>{r.title}</option>)}</select></FormRow>}
                    </div>
                    <p className="resources-link-help">Only the selected PDF will be linked. Nothing is linked automatically.</p>
                    <div className="resources-link-actions">
                      <button type="button" className="btn secondary small" disabled={!!linkingFileId} onClick={()=>setSelectedPdfId(null)}>Cancel</button>
                      <button className="btn primary small" disabled={!linkCourse||busy||!!linkingFileId||unavailableLinkPaper} aria-busy={linkingFileId===selectedPdf.id} onClick={()=>linkDriveFile(selectedPdf)}>{linkingFileId===selectedPdf.id?<LoaderCircle size={16} className="spin"/>:<Link2 size={16}/>} {linkingFileId===selectedPdf.id?'Linking…':'Confirm link'}</button>
                    </div>
                  </>}
                </>}
              </Card></div>
            </div>
            <ResourceLibrary courses={data.courses} resources={data.resources} selection={resourceCourseFilter}
              onFilter={setResourceCourseFilter} onOpen={openStudyResource}
              onAdd={driveStatusState==='ready'&&(drive.connected||drive.configured)?findPdfsToLink:undefined}/>
          </ResourcesView>}
      </main>
      {bulkReview&&tab==='library'&&<BulkResourceLinker key={bulkFiles.map(f=>f.id).join(',')} files={bulkFiles} data={data} initialCourse={linkCourse} user={user} busy={busy} run={act} onClose={()=>setBulkReview(false)} onSaved={clearBulk}/>}
      {finishReview&&active&&<FocusReviewDialog seconds={finishSeconds} maximum={reviewLimit}
        paused={active.status==='paused'} busy={focusBusy} issue={focusReviewIssue} onChange={setFinishSeconds}
        onClose={()=>setFinishReview(false)} onSave={finish}/>}
    </div>
    <nav className="mobile-nav" aria-label="Mobile navigation">{tabs.map(t=><button key={t.id} className={tab===t.id?'current':''} disabled={desktopChanging} onClick={()=>navigate(t.id)}><t.icon size={19}/><span>{t.label}</span></button>)}</nav>
    {pdf&&<pdf.Workspace pdf={pdf} session={pdfSession} openingOverlay={pdfOpeningOverlay} pickerOpen={pdfPickerOpen} items={presentedItems} pendingItems={pendingItems} completingIds={completingIds}
      resource={readerResource} course={readerCourse} resources={data.resources}
      onBrowseCourse={readerCourse&&!readerCourse.archived?()=>{minimizeReading();openCourse(readerCourse.id,pdf.weekNumber,undefined,readerResource&&isExamResource(readerResource.kind)?'exam':'course-library');}:undefined}
      onClose={closePdf} onCloseTab={closePdfTab} onSelectTab={key=>updatePdfSession(state=>selectPdf(state,key))}
      onSplit={key=>updatePdfSession(state=>setPdfSplit(state,key))}
      onResizeSplit={splitPercent=>updatePdfSession(state=>state.splitPercent===splitPercent?state:{...state,splitPercent})}
      onOpenPicker={()=>setPdfPickerOpen(true)} onMinimize={minimizeReading}
      onExpand={()=>updatePdfSession(state=>({...state,minimized:false}))}
      onPage={changePdfPage} onZoom={changePdfZoom} onMark={changePdfMark} onLoadMarks={loadPdfMarks} onToggleItem={toggle}
      focus={desktopBuild?{
        session:active,anchor:focusClock,busy:busy||focusBusy||finishReview,mode:focusMode,
        label:activeFocusItem?.title||activeFocusLabel,
        course:data.courses.find(c=>c.id===active?.course_id)?.code,
        message:readerFocusMessage,
        start:(item,mode)=>{
          setPracticeMode(null);setFocusCourse(pdf.courseId||'');setFocusItem(item);setFocusMode(mode);
          void startFocus(pdf.courseId||'',item,mode);
        },
        toggle:()=>sessionAction(active?.status==='running'?'pause':'resume'),finish:reviewFinish
      }:undefined}
      onFocus={item=>{minimizeReading();startFrom(item,pdf.courseId);}}
      onOpenResource={(r,beside)=>openStudyResource(r,undefined,{weekNumber:pdf.weekNumber,beside:beside?pdf.key:undefined})}/>}
    {pdf&&pdfPickerOpen&&<PdfFilePicker resources={data.resources} courses={data.courses} indexed={indexedFiles} tabs={pdfSession.tabs}
      currentCourseId={(tab==='courses'?courseId:undefined)||pdf.courseId} user={user} driveConnected={drive.connected}
      driveLoading={driveStatusState==='loading'||driveIndexState==='loading'}
      driveError={driveStatusState==='error'||driveIndexState==='error'}
      onRetryDrive={driveStatusState==='error'?loadDriveStatus:loadIndex}
      onClose={()=>setPdfPickerOpen(false)} onChoose={chooseReaderPdf} onAddLocalPdfs={desktopBuild?()=>goToLocalPdfs({courseId:pdf.courseId}):undefined}/>}
    {!pdf&&pdfOpeningOverlay}
  </div>{desktopChanging&&<div className="desktop-workspace-shield" role="status">
    <LoaderCircle size={18} className="spin" aria-hidden="true"/> Updating workspace…
  </div>}</>;
}
