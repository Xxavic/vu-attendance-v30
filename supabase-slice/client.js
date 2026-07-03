// ============================================================
// VUSAP — Narrow-Slice Live Backend Client (Gate 3)
// ------------------------------------------------------------
// This file is the ONLY thing that talks to Supabase. It exposes a small
// set of functions that mirror the in-memory LIVE_SESSION/RECORDS API
// closely enough that app.js's check-in functions can call these instead,
// behind the LIVE_BACKEND_ENABLED flag — see wiring notes at the bottom
// of this file for exactly which functions in app.js change and how.
//
// Nothing else in the app should import or reference this file. Every
// other screen keeps working exactly as it does today, against the
// in-memory arrays.
// ============================================================

// ------------------------------------------------------------
// CONFIG — fill these in once the Supabase project exists.
// ------------------------------------------------------------
// 1. Update the CONFIG block to have two separate password fields
const SUPABASE_CONFIG = {
  url: "https://yuvhollupschvwebfvvs.supabase.co",       
  anonKey: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inl1dmhvbGx1cHNjaHZ3ZWJmdnZzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODMwMjY5MTMsImV4cCI6MjA5ODYwMjkxM30.JDeVgbKFGFTmvCnmmtjRPa6-9s7ovHtnqzPresrgSA8",       
  demoLecturerEmail: "lecturer.demo@vusap.test",
  demoLecturerPassword: "Lecturer123!", // Add your lecturer password here
  demoStudentEmail: "student.demo@vusap.test",
  demoStudentPassword: "Student123!",   // Add your student password here
};

// ... (keep the initSupabaseClient function exactly as it is) ...

// Loaded via <script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.js"></script>
// in index.html — see wiring notes at the bottom of this file.
let supabaseClient = null;

function initSupabaseClient() {
  if (supabaseClient) return supabaseClient;
  if (typeof window.supabase === "undefined") {
    console.error("[VUSAP live backend] supabase-js not loaded — check the <script> tag in index.html");
    return null;
  }
  supabaseClient = window.supabase.createClient(SUPABASE_CONFIG.url, SUPABASE_CONFIG.anonKey);
  return supabaseClient;
}

// ------------------------------------------------------------
// AUTH
// ------------------------------------------------------------
// Minimal — just enough to authenticate as one of the two demo accounts.
// This does NOT replace the app's existing USERS-based login for every
// other screen; it's a parallel, narrower login used only to obtain a
// Supabase session for RLS purposes when LIVE_BACKEND_ENABLED is on.

// 2. Update the AUTH function to pass the correct password based on the role
async function liveBackendSignIn(role) {
  const client = initSupabaseClient();
  if (!client) return { error: "Supabase client not initialized" };

  // Dynamically select both the email AND the correct password
  const email = role === "lecturer" ? SUPABASE_CONFIG.demoLecturerEmail : SUPABASE_CONFIG.demoStudentEmail;
  const password = role === "lecturer" ? SUPABASE_CONFIG.demoLecturerPassword : SUPABASE_CONFIG.demoStudentPassword;

  const { data, error } = await client.auth.signInWithPassword({
    email,
    password, // Uses the separate password selected above
  });
  if (error) {
    console.error("[VUSAP live backend] sign-in failed:", error.message);
    return { error: error.message };
  }
  return { user: data.user };
}

async function liveBackendSignOut() {
  const client = initSupabaseClient();
  if (!client) return;
  await client.auth.signOut();
}

// ------------------------------------------------------------
// SESSION LIFECYCLE (mirrors startSession() / endSession() / regenerateSessionToken())
// ------------------------------------------------------------

async function liveStartSession({ courseCode, courseName, room, lecturerName, windowSeconds, tokenRotateSeconds }) {
  const client = initSupabaseClient();
  const { data: authData } = await client.auth.getUser();
  if (!authData?.user) return { error: "Not signed in to the live backend" };

  const pin = String(Math.floor(100000 + Math.random() * 900000));
  const token = "QR-" + Math.random().toString(36).slice(2, 10).toUpperCase();

  const { data, error } = await client
    .from("attendance_sessions")
    .insert({
      course_code: courseCode,
      course_name: courseName,
      room,
      lecturer_name: lecturerName,
      lecturer_auth_id: authData.user.id,
      window_seconds: windowSeconds,
      pin,
      token,
      token_rotate_seconds: tokenRotateSeconds,
      active: true,
    })
    .select()
    .single();

  if (error) {
    console.error("[VUSAP live backend] failed to start session:", error.message);
    return { error: error.message };
  }
  return { session: data };
}

async function liveEndSession(sessionId) {
  const client = initSupabaseClient();
  const { error } = await client
    .from("attendance_sessions")
    .update({ active: false })
    .eq("id", sessionId);
  if (error) console.error("[VUSAP live backend] failed to end session:", error.message);
  return { error: error?.message };
}

async function liveRotateSessionToken(sessionId) {
  const client = initSupabaseClient();
  const token = "QR-" + Math.random().toString(36).slice(2, 10).toUpperCase();
  const { error } = await client
    .from("attendance_sessions")
    .update({ token })
    .eq("id", sessionId);
  if (error) console.error("[VUSAP live backend] failed to rotate token:", error.message);
  return { token, error: error?.message };
}

// ------------------------------------------------------------
// CHECK-IN (mirrors completeCheckIn())
// ------------------------------------------------------------
// NOTE: this intentionally does NOT duplicate checkLateSubmissionFraud()
// or checkStudentAttendanceThreshold() logic here — per the scoping
// document (Section 4.1), those stay exactly as built in app.js and
// simply run against whatever data is passed to them, whether it came
// from the in-memory RECORDS array or from a row read back from Supabase.

async function liveCheckIn({ sessionId, reg, name, programme, status }) {
  const client = initSupabaseClient();
  const { data: authData } = await client.auth.getUser();
  if (!authData?.user) return { error: "Not signed in to the live backend" };

  const { data, error } = await client
    .from("attendance_records")
    .insert({
      session_id: sessionId,
      student_auth_id: authData.user.id,
      reg, name, programme, status,
    })
    .select()
    .single();

  if (error) {
    // Unique constraint violation = already checked in — treat as a soft
    // duplicate, matching completeCheckIn()'s existing dedupe behavior.
    if (error.code === "23505") {
      return { alreadyCheckedIn: true };
    }
    console.error("[VUSAP live backend] check-in failed:", error.message);
    return { error: error.message };
  }
  return { record: data };
}

// ------------------------------------------------------------
// REALTIME SUBSCRIPTIONS
// ------------------------------------------------------------
// Replaces refreshLiveSessionRoster()'s 1-second local-array polling, and
// replaces the Student side's need to poll for session start/end/token
// rotation. Each function returns an unsubscribe handle — callers are
// responsible for calling it when leaving the relevant screen.

// Lecturer's Live Session screen: get every new/changed check-in record
// for this session, live, without polling.
function subscribeToSessionRoster(sessionId, onChange) {
  const client = initSupabaseClient();
  const channel = client
    .channel(`roster-${sessionId}`)
    .on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "attendance_records", filter: `session_id=eq.${sessionId}` },
      (payload) => onChange(payload.new)
    )
    .subscribe();
  return () => client.removeChannel(channel);
}

// Student's Check-In screen: get notified the moment the session's token
// rotates, or the session ends — no polling, no stale QR shown.
function subscribeToSessionUpdates(sessionId, onUpdate) {
  const client = initSupabaseClient();
  const channel = client
    .channel(`session-${sessionId}`)
    .on(
      "postgres_changes",
      { event: "UPDATE", schema: "public", table: "attendance_sessions", filter: `id=eq.${sessionId}` },
      (payload) => onUpdate(payload.new)
    )
    .subscribe();
  return () => client.removeChannel(channel);
}

// ------------------------------------------------------------
// WIRING NOTES — read before touching app.js
// ------------------------------------------------------------
// 1. Add to index.html, before app.js's <script> tag:
//      <script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.js"></script>
//      <script src="supabase-slice/client.js"></script>
//
// 2. In app.js, add near the top:
//      const LIVE_BACKEND_ENABLED = false; // flip to true once Supabase is configured
//
// 3. startSession() — when LIVE_BACKEND_ENABLED, call liveStartSession()
//    instead of setting LIVE_SESSION fields directly, and store the
//    returned session's id on LIVE_SESSION.id for later reference.
//
// 4. endSession() — when LIVE_BACKEND_ENABLED, call liveEndSession(LIVE_SESSION.id).
//
// 5. startSessionTicker()'s token rotation branch — when LIVE_BACKEND_ENABLED,
//    call liveRotateSessionToken(LIVE_SESSION.id) instead of mutating
//    LIVE_SESSION.token locally.
//
// 6. completeCheckIn() — when LIVE_BACKEND_ENABLED, call liveCheckIn()
//    instead of pushing into RECORDS directly. checkLateSubmissionFraud()
//    and checkStudentAttendanceThreshold() still run exactly as before,
//    just fed with the same reg/status values either way.
//
// 7. refreshLiveSessionRoster() — when LIVE_BACKEND_ENABLED, this becomes
//    a no-op; the roster instead updates via subscribeToSessionRoster()'s
//    callback, called once when renderStartSession() first mounts.
//
// 8. handleScannedQrPayload() / PIN validation — when LIVE_BACKEND_ENABLED,
//    compare against LIVE_SESSION.token as kept in sync by
//    subscribeToSessionUpdates(), not a fresh read each time.
//
// None of these changes should touch any function outside this list.
