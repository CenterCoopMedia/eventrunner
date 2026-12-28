// Firestore rules tests, run against the emulator via `npm run test:rules`.
// Pins the v1 rules from docs/adr/0001-event-platform-v1.md (decision 5):
// public config (minus config/bootstrap), visibility-gated published CMS
// collections, admin-only drafts and bookkeeping, deny-all everywhere else.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from "@firebase/rules-unit-testing";
import {
  collection,
  doc,
  deleteDoc,
  deleteField,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from "firebase/firestore";

const ADMIN_EMAIL = "admin@example.com";
const STAFF_EMAIL = "staff@example.com";
const require = createRequire(import.meta.url);
const { buildPublicSpeaker } = require("../packages/shared/src/speaker.cjs");

/**
 * Every collection an admin may read directly from the browser, with the
 * tier it asks for (issue #186). `admin` here is "either tier"; `operator`
 * is adminEmails only. The bootstrap doc itself is on no list on purpose:
 * it is server-only for both tiers, and the config block below pins that.
 * A new admin-readable collection is added HERE, so the both-tiers matrix
 * below covers it without a hand-written case.
 */
const ADMIN_READABLE = [
  { path: "cmsContent/hidden", tier: "admin" },
  { path: "cmsContent_drafts/pub", tier: "admin" },
  { path: "cmsSchedule/hidden", tier: "admin" },
  { path: "cmsSchedule_drafts/pub", tier: "admin" },
  { path: "cmsOrganizations/hidden", tier: "admin" },
  { path: "cmsOrganizations_drafts/pub", tier: "admin" },
  { path: "cmsTimeline/hidden", tier: "admin" },
  { path: "cmsTimeline_drafts/pub", tier: "admin" },
  { path: "cmsUpdates/hidden", tier: "admin" },
  { path: "cmsUpdates_drafts/pub", tier: "admin" },
  { path: "cmsPages/hidden", tier: "admin" },
  { path: "cmsPages_drafts/pub", tier: "admin" },
  { path: "cmsVersionHistory/v1", tier: "admin" },
  { path: "cmsPublishQueue/q1", tier: "admin" },
  { path: "cmsMeta/pending", tier: "admin" },
  { path: "admin_logs/l1", tier: "operator" },
  { path: "media_assets/asset-1", tier: "admin" },
  { path: "users/pending-1", tier: "admin" },
  { path: "users_public/private-profile", tier: "admin" },
  { path: "speakers/spk-tier", tier: "admin" },
  // A speaker's private logistics answers (ADR 0008 §3): staff only.
  { path: "speaker_logistics/spk-tier", tier: "admin" },
  // A small event's meeting link: staff only.
  { path: "event_private/event-tier", tier: "admin" },
  { path: "event_signup_totals/event-tier", tier: "admin" },
  // Registration answers (ADR 0008 §4): staff, plus the ticket holder below.
  { path: "ticket_answers/t-tier", tier: "admin" },
  { path: "feedback/f-tier", tier: "admin" },
  { path: "change_requests/cr-tier", tier: "admin" },
  // Change request email settings (issue #330): staff see whether the
  // notices are on; only an operator changes them, through the endpoint.
  { path: "change_request_settings/notices", tier: "admin" },
  { path: "session_pitches/pitch-tier", tier: "admin" },
  // Pitch email settings (issue #324): the receipt mode and edited wording.
  { path: "session_pitch_settings/notices", tier: "admin" },
  // Session confirmation delivery records: staff read them on the speaker
  // editor; only sendSessionConfirmation writes them.
  { path: "session_confirmations/sess-tier__spk-tier", tier: "admin" },
  // A speaker-only live update (issue #200): both tiers read every audience.
  { path: "live_updates/lu-tier", tier: "admin" },
  // The attendee feed (issue #506): staff read posts and reports with the
  // flags off. The feed's own block below covers attendee reads.
  { path: "social_posts/sp-tier", tier: "admin" },
  { path: "social_reports/sr-tier", tier: "admin" },
  // Custom badge removal decisions (ADR 0011 section 4): private to staff
  // and operators. The attendee the decision is about cannot read it.
  { path: "custom_badge_blocks/attendee-1", tier: "admin" },
  { path: "custom_badge_decisions/cbd-tier", tier: "admin" },
  // Custom badge reports (ADR 0011 section 6): private to staff and
  // operators. Neither the reporter nor the reported attendee reads one.
  { path: "custom_badge_reports/cbr-tier", tier: "admin" },
];

/**
 * Every publishable collections from ADR §8.4 — the rules blocks are
 * hand-duplicated per collection, so the matrix below must pin every one.
 */
const PUBLISHABLE = [
  "cmsContent",
  "cmsSchedule",
  "cmsOrganizations",
  "cmsTimeline",
  "cmsUpdates",
  "cmsPages",
  "cmsEvents",
];

let testEnv;

/** Anonymous client. */
function anon() {
  return testEnv.unauthenticatedContext().firestore();
}

/**
 * Signed-in client whose (verified) email is on config/bootstrap.adminEmails
 * — the OPERATOR tier (issue #186). Every pre-tier "admin" expectation in
 * this file is an operator expectation, which is the point of keeping the
 * list's name: an existing deployment's admins lose nothing.
 */
function admin() {
  return testEnv
    .authenticatedContext("admin-1", {
      email: ADMIN_EMAIL,
      email_verified: true,
    })
    .firestore();
}

/** Signed-in client whose (verified) email is on config/bootstrap.staffEmails only. */
function staff() {
  return testEnv
    .authenticatedContext("staff-1", {
      email: STAFF_EMAIL,
      email_verified: true,
    })
    .firestore();
}

/** Signed-in client whose email is NOT on the admin allowlist. */
function nonAdmin() {
  return testEnv
    .authenticatedContext("attendee-1", {
      email: "attendee@example.com",
      email_verified: true,
    })
    .firestore();
}

/**
 * Signed-in client for one of the seeded attendee accounts below (§3.4).
 * Their `users` doc — not the token — decides directory access.
 */
function attendee(uid) {
  return testEnv
    .authenticatedContext(uid, {
      email: `${uid}@example.com`,
      email_verified: true,
    })
    .firestore();
}

/** Flip config/features.publicAttendeeProfiles (server-owned: rules-disabled). */
async function setPublicProfilesFeature(enabled) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), "config/features"), {
      attendeeDirectory: true,
      publicAttendeeProfiles: enabled,
    });
  });
}

/**
 * The attendee accounts the §3.4 read rules branch on. `registrationStatus`
 * and `speakerId` are server-owned, so these are seeded with rules disabled,
 * exactly as the users/ triggers would write them.
 */
const ATTENDEES = {
  "pending-1": { registrationStatus: "pending", speakerId: null },
  "approved-1": { registrationStatus: "approved", speakerId: null },
  // A speaker whose registration never advanced past pending: speakerId, not
  // the status, is what grants them attendee access (§3.4).
  "speaker-1": { registrationStatus: "pending", speakerId: "spk-1" },
  // A removed speaker keeps their attendee account (#1815): removedSpeakerId
  // grants attendee access, and no speaker-only grant reads it.
  "removed-speaker-1": { registrationStatus: "pending", speakerId: null, removedSpeakerId: "spk-2" },
  // Staff revoked that kept account; the revocation wins.
  "revoked-removed-speaker-1": { registrationStatus: "revoked", speakerId: null, removedSpeakerId: "spk-3" },
};
beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: "demo-run-of-show",
    firestore: { rules: readFileSync("firestore.rules", "utf8") },
  });
  // Seed server-written docs with rules disabled: the rules themselves
  // allow no client writes anywhere.
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, "config/bootstrap"), {
      adminEmails: [ADMIN_EMAIL],
      staffEmails: [STAFF_EMAIL],
    });
    await setDoc(doc(db, "config/event"), { title: "Test event" });
    // One row each in the two admin-readable collections the later suites
    // seed inside their own beforeAll, so the both-tiers matrix has a
    // document to read whatever order the suites run in.
    await setDoc(doc(db, "speakers/spk-tier"), {
      firstName: "Tier",
      lastName: "Fixture",
      slug: "tier-fixture",
      email: "tier@example.com",
      status: "draft",
      uid: null,
    });
    await setDoc(doc(db, "ticket_answers/t-tier"), { ticketId: "t-tier", uid: "tier-holder", answers: {} });
    await setDoc(doc(db, "event_private/event-tier"), { joinUrl: "https://example.org/meet", joinNotes: null, revision: 1 });
    await setDoc(doc(db, "event_signup_totals/event-tier"), { registered: 3 });
    await setDoc(doc(db, "speaker_logistics/spk-tier"), {
      speakerId: "spk-tier",
      travel: "Train",
      accessNeeds: null,
      avNeeds: null,
    });
    await setDoc(doc(db, "feedback/f-tier"), {
      message: "Tier fixture.",
      email: null,
      category: "other",
      status: "new",
      createdAt: new Date(),
    });
    await setDoc(doc(db, "change_requests/cr-tier"), {
      message: "Tier fixture.",
      page: null,
      status: "new",
      uid: "attendee-1",
      email: "attendee@example.com",
      createdAt: new Date(),
      updatedAt: null,
      updatedBy: null,
    });
    await setDoc(doc(db, "session_pitches/pitch-tier"), {
      title: "Tier fixture",
      description: "A private pitch used to verify admin read access.",
      organization: null,
      format: null,
      status: "new",
      reviewRevision: 0,
      uid: "attendee-1",
      email: "attendee@example.com",
      privateNotes: null,
      createdAt: new Date(),
      reviewedAt: null,
      reviewedBy: null,
    });
    await setDoc(doc(db, "live_updates/lu-tier"), {
      message: "Tier fixture.",
      audience: "speakers",
      category: null,
      pinned: false,
      postedAt: new Date(),
    });
    await setDoc(doc(db, "social_posts/sp-tier"), {
      state: "active",
      authorUid: "attendee-1",
      text: "Tier fixture.",
      createdAt: new Date(),
      parentPostId: null,
    });
    await setDoc(doc(db, "social_reports/sr-tier"), { postId: "sp-tier", reporterUid: "attendee-1", createdAt: new Date() });
    await setDoc(doc(db, "custom_badge_blocks/attendee-1"), { uid: "attendee-1", labels: ["news nerd"], updatedAt: new Date() });
    await setDoc(doc(db, "custom_badge_decisions/cbd-tier"), {
      uid: "attendee-1",
      label: "news nerd",
      action: "removed",
      reason: "other",
      actorUid: "staff-1",
      at: new Date(),
      policyVersion: null,
      reportId: null,
    });
    await setDoc(doc(db, "custom_badge_reports/cbr-tier"), {
      targetUid: "attendee-1",
      label: "News Nerd",
      labelKey: "news nerd",
      reporterUid: "approved-1",
      createdAt: new Date(),
      status: "open",
    });
    await setDoc(doc(db, "session_pitch_settings/notices"), {
      receiptMode: "automatic",
      templates: {},
    });
    await setDoc(doc(db, "session_confirmations/sess-tier__spk-tier"), {
      sessionId: "sess-tier",
      speakerId: "spk-tier",
      state: "sent",
      attempt: 1,
      named: { title: "Tier fixture", time: "2027-05-13 · 10:00 AM", room: "Room B" },
    });
    await setDoc(doc(db, "change_request_settings/notices"), {
      acknowledgement: "automatic",
      outcome: "off",
      revision: 1,
    });
    // publicAttendeeProfiles starts OFF: the rules gate a move to `public`
    // profile visibility on it, and setPublicProfilesFeature() flips it.
    await setDoc(doc(db, "config/features"), {
      attendeeDirectory: true,
      publicAttendeeProfiles: false,
    });
    for (const c of PUBLISHABLE) {
      await setDoc(doc(db, `${c}/pub`), {
        body: "published",
        translations: { es: { label: "Texto publicado" } },
        visible: true,
        revision: 1,
      });
      await setDoc(doc(db, `${c}/hidden`), {
        body: "unpublished",
        visible: false,
        revision: 1,
      });
      await setDoc(doc(db, `${c}_drafts/pub`), {
        body: "draft",
        translations: { es: { label: "PRIVATE_UNPUBLISHED_TRANSLATION" } },
        visible: true,
        status: "dirty",
        basedOnRevision: 1,
      });
    }
    await setDoc(doc(db, "cmsVersionHistory/v1"), { collection: "cmsPages" });
    await setDoc(doc(db, "cmsPublishQueue/q1"), { status: "complete" });
    await setDoc(doc(db, "cmsMeta/pending"), {
      schemaVersion: 1,
      counts: Object.fromEntries(PUBLISHABLE.map((collection) => [collection, 0])),
      updatedAt: new Date(),
    });
    await setDoc(doc(db, "admin_logs/l1"), { action: "cmsPublish" });
    await setDoc(doc(db, "media_assets/asset-1"), {
      path: "cms-images/asset-1/hero.png",
      contentType: "image/png",
      size: 1024,
      alt: "A hero image",
      uploadedBy: ADMIN_EMAIL,
      createdAt: new Date(),
    });
    await setDoc(doc(db, "media_captions/asset-1"), { caption: "In the courtyard", credit: "Dana Lee" });

    for (const [uid, account] of Object.entries(ATTENDEES)) {
      await setDoc(doc(db, `users/${uid}`), {
        uid,
        email: `${uid}@example.com`,
        displayName: uid,
        pronouns: "",
        bio: "",
        organization: "",
        jobTitle: "",
        photoPath: null,
        socialHandles: {},
        badges: [],
        profileVisibility: "attendees_only",
        profileComplete: true,
        approvalSource: null,
        role: "attendee",
        ...account,
      });
      await setDoc(doc(db, `users_public/${uid}`), {
        uid,
        displayName: uid,
        badges: [],
        profileVisibility: "attendees_only",
        speakerId: account.speakerId,
      });
    }
    // One projection per visibility value, owned by nobody in the test set,
    // so every read below is a read of somebody else's profile.
    for (const [id, visibility] of [
      ["public-profile", "public"],
      ["attendees-profile", "attendees_only"],
      ["private-profile", "private"],
    ]) {
      await setDoc(doc(db, `users_public/${id}`), {
        uid: id,
        displayName: id,
        badges: [],
        profileVisibility: visibility,
        speakerId: null,
      });
    }
  });
});

afterAll(async () => {
  await testEnv?.cleanup();
});

describe("config", () => {
  it("allows anonymous reads of public config docs", async () => {
    await assertSucceeds(getDoc(doc(anon(), "config/event")));
    await assertSucceeds(getDoc(doc(anon(), "config/organizer")));
  });

  it("denies config/bootstrap to anonymous clients", async () => {
    await assertFails(getDoc(doc(anon(), "config/bootstrap")));
  });

  it("denies config/providers to every client", async () => {
    await assertFails(getDoc(doc(anon(), "config/providers")));
    await assertFails(getDoc(doc(nonAdmin(), "config/providers")));
  });

  it("lets only the event team read config/email", async () => {
    await assertFails(getDoc(doc(anon(), "config/email")));
    await assertFails(getDoc(doc(nonAdmin(), "config/email")));
    await assertSucceeds(getDoc(doc(admin(), "config/email")));
    await assertSucceeds(getDoc(doc(staff(), "config/email")));
  });
  it("lets only the event team read config/mail", async () => {
    await assertFails(getDoc(doc(anon(), "config/mail")));
    await assertFails(getDoc(doc(nonAdmin(), "config/mail")));
    await assertSucceeds(getDoc(doc(admin(), "config/mail")));
    await assertSucceeds(getDoc(doc(staff(), "config/mail")));
  });

  it("denies config/bootstrap to non-admin clients", async () => {
    await assertFails(getDoc(doc(nonAdmin(), "config/bootstrap")));
  });

  it("denies config/bootstrap even to admin-token clients, of either tier", async () => {
    await assertFails(getDoc(doc(admin(), "config/bootstrap")));
    await assertFails(getDoc(doc(staff(), "config/bootstrap")));
  });

  it("denies all client writes to config", async () => {
    await assertFails(setDoc(doc(anon(), "config/event"), { title: "x" }));
    await assertFails(setDoc(doc(admin(), "config/event"), { title: "x" }));
  });

  it("refuses a staff branding write, and an operator's too — config is written by the server alone (issue 186)", async () => {
    // The tier split for WRITES is enforced by the server (updateTheme is
    // operator-only there); the rules' part is that no browser, whatever
    // its tier, writes a config document directly.
    for (const docId of ["theme", "features", "event", "badges", "organizer", "bootstrap"]) {
      await assertFails(setDoc(doc(staff(), `config/${docId}`), { touched: true }));
      await assertFails(updateDoc(doc(staff(), `config/${docId}`), { touched: true }));
      await assertFails(setDoc(doc(admin(), `config/${docId}`), { touched: true }));
    }
  });
});

// The two admin tiers (issue #186): every admin-readable collection, read
// as an operator and as a staff member. The matrix is the done-when line —
// "rules tests cover both tiers on every admin collection" — so a new
// admin-readable collection joins ADMIN_READABLE rather than getting a
// one-off case that could describe one tier and forget the other.
describe("admin tiers on every admin-readable collection (issue 186)", () => {
  for (const { path, tier } of ADMIN_READABLE) {
    it(`${path}: operator reads it`, async () => {
      await assertSucceeds(getDoc(doc(admin(), path)));
    });

    if (tier === "admin") {
      it(`${path}: staff reads it too`, async () => {
        await assertSucceeds(getDoc(doc(staff(), path)));
      });
    } else {
      it(`${path}: staff is refused — ${tier} tier only`, async () => {
        await assertFails(getDoc(doc(staff(), path)));
      });
    }

    it(`${path}: a signed-in non-admin and an anonymous client are refused`, async () => {
      await assertFails(getDoc(doc(nonAdmin(), path)));
      await assertFails(getDoc(doc(anon(), path)));
    });

    it(`${path}: neither tier may write it`, async () => {
      await assertFails(setDoc(doc(staff(), path), { touched: true }));
      await assertFails(setDoc(doc(admin(), path), { touched: true }));
    });
  }

  it("the tier probe: staff may list a draft collection and may not list admin_logs", async () => {
    // AuthContext.jsx learns "admin" from the first read and "operator"
    // from the second; both are limit-1 list queries, so the shape is
    // pinned here and not only the single-document reads above.
    await assertSucceeds(getDocs(query(collection(staff(), "cmsContent_drafts"), limit(1))));
    await assertFails(getDocs(query(collection(staff(), "admin_logs"), limit(1))));
    await assertSucceeds(getDocs(query(collection(admin(), "admin_logs"), limit(1))));
  });

  it("staff access is case-insensitive on the token side, and needs a verified email", async () => {
    const mixedCase = testEnv
      .authenticatedContext("staff-2", { email: "Staff@Example.com", email_verified: true })
      .firestore();
    await assertSucceeds(getDoc(doc(mixedCase, "cmsContent_drafts/pub")));
    const unverified = testEnv
      .authenticatedContext("staff-3", { email: STAFF_EMAIL, email_verified: false })
      .firestore();
    await assertFails(getDoc(doc(unverified, "cmsContent_drafts/pub")));
  });

  it("an address on both lists is an operator — the wider grant wins", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "config/bootstrap"), {
        adminEmails: [ADMIN_EMAIL, STAFF_EMAIL],
        staffEmails: [STAFF_EMAIL],
      });
    });
    await assertSucceeds(getDoc(doc(staff(), "admin_logs/l1")));
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "config/bootstrap"), {
        adminEmails: [ADMIN_EMAIL],
        staffEmails: [STAFF_EMAIL],
      });
    });
  });

  it("a bootstrap document with no staffEmails field at all — every deployment set up before the split — keeps the operator working and admits no staff", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "config/bootstrap"), { adminEmails: [ADMIN_EMAIL] });
    });
    await assertSucceeds(getDoc(doc(admin(), "cmsContent_drafts/pub")));
    await assertSucceeds(getDoc(doc(admin(), "admin_logs/l1")));
    await assertFails(getDoc(doc(staff(), "cmsContent_drafts/pub")));
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "config/bootstrap"), {
        adminEmails: [ADMIN_EMAIL],
        staffEmails: [STAFF_EMAIL],
      });
    });
  });
});

// The speaker editor's Sessions panel lists every confirmation record
// (sendSessionConfirmation). The matrix above reads one document; this pins
// the list query the panel runs.
describe("session confirmation records", () => {
  it("staff may list them; an attendee and an anonymous client may not, and no client writes one", async () => {
    await assertSucceeds(getDocs(collection(staff(), "session_confirmations")));
    await assertSucceeds(getDocs(collection(admin(), "session_confirmations")));
    await assertFails(getDocs(collection(nonAdmin(), "session_confirmations")));
    await assertFails(getDocs(collection(anon(), "session_confirmations")));
    await assertFails(setDoc(doc(staff(), "session_confirmations/s__p"), { state: "sent" }));
    await assertFails(setDoc(doc(nonAdmin(), "session_confirmations/s__p"), { state: "sent" }));
  });
});

// The version history page (issue #195) lists a collection's records from
// two unfiltered list queries, the live collection and its drafts. The tier
// matrix above reads single documents only, so the query shape the page
// runs is pinned here, with a hidden live doc and a draft in every one.
describe("the version history record list (issue 195)", () => {
  it("both tiers may list every live and draft collection; a non-admin and an anonymous client may not", async () => {
    for (const c of PUBLISHABLE) {
      for (const name of [c, `${c}_drafts`]) {
        await assertSucceeds(getDocs(collection(admin(), name)));
        await assertSucceeds(getDocs(collection(staff(), name)));
        await assertFails(getDocs(collection(nonAdmin(), name)));
        await assertFails(getDocs(collection(anon(), name)));
      }
    }
  });
});

for (const c of PUBLISHABLE) {
  describe(`${c} two-revision model`, () => {
    it("allows anonymous read of a visible live doc", async () => {
      const published = await assertSucceeds(getDoc(doc(anon(), `${c}/pub`)));
      expect(published.data().translations).toEqual({ es: { label: "Texto publicado" } });
    });

    it("denies anonymous read of a visible:false live doc", async () => {
      await assertFails(getDoc(doc(anon(), `${c}/hidden`)));
    });

    it("denies anonymous read of any draft", async () => {
      await assertFails(getDoc(doc(anon(), `${c}_drafts/pub`)));
    });

    it("denies authenticated non-admin read of any draft", async () => {
      await assertFails(getDoc(doc(nonAdmin(), `${c}_drafts/pub`)));
    });

    it("allows admin read of hidden live docs and drafts", async () => {
      await assertSucceeds(getDoc(doc(admin(), `${c}/hidden`)));
      await assertSucceeds(getDoc(doc(admin(), `${c}_drafts/pub`)));
    });

    it("allows admin read with a mixed-case token email (rules lowercase it)", async () => {
      const db = testEnv
        .authenticatedContext("admin-3", {
          email: "Admin@Example.com",
          email_verified: true,
        })
        .firestore();
      await assertSucceeds(getDoc(doc(db, `${c}_drafts/pub`)));
    });

    it("denies admin read when the token email is unverified", async () => {
      const db = testEnv
        .authenticatedContext("admin-2", {
          email: ADMIN_EMAIL,
          email_verified: false,
        })
        .firestore();
      await assertFails(getDoc(doc(db, `${c}_drafts/pub`)));
    });

    it("denies all client writes, admin included", async () => {
      await assertFails(setDoc(doc(admin(), `${c}/pub`), { body: "x" }));
      await assertFails(
        setDoc(doc(admin(), `${c}_drafts/pub`), { body: "x" }),
      );
    });
  });
}

describe("publish bookkeeping collections", () => {
  for (const path of [
    "cmsVersionHistory/v1",
    "cmsPublishQueue/q1",
    "cmsMeta/pending",
    "admin_logs/l1",
  ]) {
    it(`allows admin read of ${path} but no one else`, async () => {
      await assertSucceeds(getDoc(doc(admin(), path)));
      await assertFails(getDoc(doc(nonAdmin(), path)));
      await assertFails(getDoc(doc(anon(), path)));
    });

    it(`denies all client writes to ${path}`, async () => {
      await assertFails(setDoc(doc(admin(), path), { x: 1 }));
    });
  }

  it("does not expose other cmsMeta documents", async () => {
    await assertFails(getDoc(doc(admin(), "cmsMeta/other")));
    await assertFails(getDoc(doc(staff(), "cmsMeta/other")));
  });
});

// The media library's index (ADR 0001, decision 5). Rows are written only by
// mediaUpload / mediaUpdateMetadata / mediaDelete through the Admin SDK; the
// admin UI reads them directly so the browser can list and filter without a
// callable per keystroke.
describe("media_assets", () => {
  it("allows an admin to read one asset row and to list the collection", async () => {
    await assertSucceeds(getDoc(doc(admin(), "media_assets/asset-1")));
    await assertSucceeds(getDocs(collection(admin(), "media_assets")));
  });

  it("denies reads to non-admins and anonymous clients", async () => {
    // The index enumerates assets attached to nothing, or to unpublished
    // drafts — a pre-announcement leak of exactly the shape §8.4 separates
    // the draft collections to prevent.
    await assertFails(getDoc(doc(nonAdmin(), "media_assets/asset-1")));
    await assertFails(getDoc(doc(anon(), "media_assets/asset-1")));
    await assertFails(getDocs(collection(nonAdmin(), "media_assets")));
  });

  it("denies every client write, admin included", async () => {
    // A client that could write a row could point an existing asset id at
    // any object path — including one it uploaded under profile-photos.
    for (const db of [anon(), nonAdmin(), admin()]) {
      await assertFails(
        setDoc(doc(db, "media_assets/asset-2"), { path: "cms-images/x/y.png" }),
      );
    }
    await assertFails(updateDoc(doc(admin(), "media_assets/asset-1"), { alt: "x" }));
    await assertFails(deleteDoc(doc(admin(), "media_assets/asset-1")));
  });
});

describe("media_captions", () => {
  it("allows a direct public read and denies enumeration and client writes", async () => {
    const reference = "media_captions/asset-1";
    const read = await assertSucceeds(getDoc(doc(anon(), reference)));
    expect(read.data()).toEqual({ caption: "In the courtyard", credit: "Dana Lee" });
    await assertFails(getDocs(collection(anon(), "media_captions")));
    await assertFails(getDocs(collection(admin(), "media_captions")));
    await assertFails(updateDoc(doc(admin(), reference), { caption: "Unapproved change" }));
  });
});

describe("server-only collections stay deny-all", () => {
  for (const c of [
    "auth_challenges",
    "auth_rate_limits",
    "auth_send_ceiling",
    "sent_emails",
    "email_claims",
    // Stored first answers to a write, replayed for a repeat (#1790).
    "request_replays",
    // The codes in private calendar addresses (#2273), one per account.
    "calendar_addresses",
    // Announcement email (issues #202, #490): recipient lists, signing keys,
    // opt-outs, and the unsubscribe rate limit.
    "announcement_sends",
    // Saved announcement messages (issue #496): staff reach them only
    // through the announcementMessages endpoint.
    "announcement_messages",
    "email_suppressions",
    "unsubscribe_rate_limits",
    "system_errors",
    "client_error_rate_limits",
    "system_error_counts",
    "web_vitals_daily",
    "email_templates",
    // The change request rate limit (issue #188), one document per account.
    "change_request_rate_limits",
    "session_pitch_rate_limits",
    // The attendee feed post rate limit (issue #1611), one document per author.
    "social_post_rate_limits",
    "cmsContentSectionLocks",
    "speaker_slugs",
    "speaker_invites",
    // Staff CSV import keys: the external ID map and the last imported values.
    "record_imports",
    // Speaker reminder bookkeeping: the batch and time of the last reminder.
    "speaker_reminders",
    // Reminder schedules (issue #518): settings, run lease, send ledger.
    "reminder_schedules",
    "reminder_schedule_runs",
    "reminder_ledger",
    // Ticketing (ADR 0001, decision 6). `tickets` names every purchaser's
    // address and who claimed it; `ticket_webhook_deliveries` is the dedup
    // claim store a forged pre-claim could use to make a real delivery
    // acknowledge work it never did; `ticket_sync_queue` is the one
    // sanctioned queue (§10 q9).
    "tickets",
    "ticket_webhook_deliveries",
    "ticket_sync_queue",
    "ticket_catalog",
    "ticket_inventory",
    "ticket_orders",
    "ticket_access_policies",
    "ticket_access_grants",
    "ticket_payment_attempts",
    "ticket_promo_codes",
    "ticket_answer_holds",
    "web_address",
    // Invoicing (issue #208): billing contacts, the issuer's bank details,
    // and the gapless number sequence.
    "invoices",
    "invoice_counters",
    "invoice_settings",
  ]) {
    it(`denies all access to ${c}, admin included`, async () => {
      await assertFails(getDoc(doc(anon(), `${c}/d1`)));
      await assertFails(getDoc(doc(admin(), `${c}/d1`)));
      await assertFails(setDoc(doc(admin(), `${c}/d1`), { x: 1 }));
    });
  }

  it("keeps field-performance aggregates closed to every browser tier", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "web_vitals_daily/2026-11-12__mobile__Lw"), {
        day: "2026-11-12",
        route: "/",
        device: "mobile",
        counts: { LCP: { 25: 4 } },
        expiresAt: new Date("2026-12-12T00:00:00Z"),
      });
    });
    for (const db of [anon(), nonAdmin(), staff(), admin()]) {
      await assertFails(getDoc(doc(db, "web_vitals_daily/2026-11-12__mobile__Lw")));
      await assertFails(getDocs(collection(db, "web_vitals_daily")));
      await assertFails(setDoc(doc(db, "web_vitals_daily/forged"), { counts: { LCP: { 1: 1 } } }));
      await assertFails(deleteDoc(doc(db, "web_vitals_daily/2026-11-12__mobile__Lw")));
    }
  });

  // The email log (issue #183) reads sent_emails through listSentEmails and
  // getSentEmail on the server. The rules stay closed: no tier lists the
  // collection or reads a row from the browser, because a stored body can
  // hold personal data and a list would carry every recipient.
  it("denies a list query on sent_emails to admin, staff and non-admin, and a get to staff and non-admin", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "sent_emails/logged-1"), {
        to: "reader@example.com",
        subject: "Welcome",
        source: "feedback",
        status: "sent",
        bodyStored: true,
        html: "<p>Hello.</p>",
        sentAt: new Date(1000),
      });
    });
    for (const db of [admin(), staff(), nonAdmin()]) {
      await assertFails(getDocs(collection(db, "sent_emails")));
      await assertFails(getDocs(query(collection(db, "sent_emails"), where("source", "==", "feedback"))));
    }
    for (const db of [staff(), nonAdmin()]) {
      await assertFails(getDoc(doc(db, "sent_emails/logged-1")));
    }
  });

  // Saved announcement messages (issue #496) and the send records (#497)
  // are read through staff endpoints only: no tier lists them, reads one,
  // writes one, or removes one from the browser.
  it("denies every client list, read, write and delete on saved messages and send records, admin included", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "announcement_messages/msg-1"), {
        name: "Weekly note",
        subject: "Doors open at nine",
        message: "Bring your badge.",
        linkUrl: "",
        linkLabel: "",
        createdAt: new Date(1000),
        updatedAt: new Date(1000),
      });
      await setDoc(doc(ctx.firestore(), "announcement_sends/send-1"), {
        status: "sent",
        subject: "Doors open at nine",
        recipients: [{ uid: "a", email: "reader@example.com" }],
        createdAt: new Date(1000),
      });
    });
    for (const db of [admin(), staff(), nonAdmin(), anon()]) {
      for (const c of ["announcement_messages", "announcement_sends"]) {
        await assertFails(getDocs(collection(db, c)));
        await assertFails(getDocs(query(collection(db, c), orderBy("createdAt", "desc"))));
      }
      await assertFails(getDoc(doc(db, "announcement_messages/msg-1")));
      await assertFails(getDoc(doc(db, "announcement_sends/send-1")));
      await assertFails(setDoc(doc(db, "announcement_messages/msg-2"), { name: "x", subject: "s", message: "m" }));
      await assertFails(updateDoc(doc(db, "announcement_messages/msg-1"), { name: "y" }));
      await assertFails(deleteDoc(doc(db, "announcement_messages/msg-1")));
    }
  });

  it("denies unmatched collections (catch-all)", async () => {
    await assertFails(getDoc(doc(anon(), "activity_logs/a1")));
    await assertFails(setDoc(doc(nonAdmin(), "activity_logs/a1"), { x: 1 }));
    await assertFails(setDoc(doc(admin(), "activity_logs/a1"), { x: 1 }));
  });
});

describe("ticketing stays server-only (ADR 0001, decision 6; issue #29)", () => {
  beforeAll(async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, "tickets/tkt-1"), {
        externalId: "tkt-1",
        orderId: "ord-1",
        email: "attendee@example.com",
        status: "valid",
        // The signed-in non-admin in this suite.
        claimedByUid: "attendee-1",
      });
      await setDoc(doc(db, "ticket_webhook_deliveries/del-1"), { deliveryId: "del-1", orderId: "ord-1" });
      await setDoc(doc(db, "ticket_sync_queue/ord-1"), { orderId: "ord-1", status: "pending" });
    });
  });

  it("denies a ticket read even to the account that claimed it", async () => {
    await assertFails(getDoc(doc(nonAdmin(), "tickets/tkt-1")));
    await assertFails(getDoc(doc(anon(), "tickets/tkt-1")));
    await assertFails(getDoc(doc(admin(), "tickets/tkt-1")));
  });

  it("denies a list query over tickets — no attendee enumeration", async () => {
    await assertFails(
      getDocs(query(collection(nonAdmin(), "tickets"), where("status", "==", "valid"))),
    );
  });

  it("denies a self-claim written straight to the ticket document", async () => {
    await assertFails(
      updateDoc(doc(nonAdmin(), "tickets/tkt-1"), { claimedByUid: "attendee-1" }),
    );
  });

  it("denies pre-claiming a webhook delivery id", async () => {
    await assertFails(
      setDoc(doc(nonAdmin(), "ticket_webhook_deliveries/del-2"), { deliveryId: "del-2" }),
    );
    await assertFails(getDoc(doc(nonAdmin(), "ticket_webhook_deliveries/del-1")));
  });

  it("denies every client touch of the sync queue", async () => {
    await assertFails(getDoc(doc(admin(), "ticket_sync_queue/ord-1")));
    await assertFails(setDoc(doc(admin(), "ticket_sync_queue/ord-2"), { status: "pending" }));
    await assertFails(deleteDoc(doc(admin(), "ticket_sync_queue/ord-1")));
  });
});

describe("invoicing stays server-only for both admin tiers (issue 208)", () => {
  beforeAll(async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, "invoices/inv_0123456789abcdef0123"), {
        status: "draft",
        number: null,
        billTo: { name: "Example Press", email: "billing@example.org" },
        totals: { total: 100 },
      });
      await setDoc(doc(db, "invoice_counters/current"), { lastNumber: 3 });
      await setDoc(doc(db, "invoice_settings/current"), {
        prefix: "INV",
        paymentInstructions: "Account 000000.",
      });
    });
  });

  it("denies a read and a list of every invoice collection to operator, staff and attendee", async () => {
    for (const db of [admin(), staff(), nonAdmin(), anon()]) {
      await assertFails(getDoc(doc(db, "invoices/inv_0123456789abcdef0123")));
      await assertFails(getDocs(collection(db, "invoices")));
      await assertFails(getDocs(query(collection(db, "invoices"), where("status", "==", "draft"))));
      await assertFails(getDoc(doc(db, "invoice_counters/current")));
      await assertFails(getDoc(doc(db, "invoice_settings/current")));
    }
  });

  it("denies every client write, so totals, numbers and bank details change only on the server", async () => {
    for (const db of [admin(), staff()]) {
      await assertFails(setDoc(doc(db, "invoices/inv_fedcba98765432100000"), { status: "draft" }));
      await assertFails(updateDoc(doc(db, "invoices/inv_0123456789abcdef0123"), { totals: { total: 1 } }));
      await assertFails(deleteDoc(doc(db, "invoices/inv_0123456789abcdef0123")));
      await assertFails(updateDoc(doc(db, "invoice_counters/current"), { lastNumber: 1 }));
      await assertFails(setDoc(doc(db, "invoice_settings/current"), { paymentInstructions: "Other account." }));
    }
  });
});

describe("the private bookmarks subcollection under users/{uid}", () => {
  it("allows a user to read their own bookmark membership docs, denies everyone else", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "users/attendee-1/bookmarks/session-1"), {
        bookmarkedAt: new Date(),
      });
    });
    await assertSucceeds(getDoc(doc(nonAdmin(), "users/attendee-1/bookmarks/session-1")));
    await assertFails(getDoc(doc(anon(), "users/attendee-1/bookmarks/session-1")));
    const other = testEnv
      .authenticatedContext("attendee-2", { email: "other@example.com", email_verified: true })
      .firestore();
    await assertFails(getDoc(doc(other, "users/attendee-1/bookmarks/session-1")));
  });

  it("denies all client writes to the bookmarks subcollection, owner included", async () => {
    await assertFails(
      setDoc(doc(nonAdmin(), "users/attendee-1/bookmarks/session-1"), { bookmarkedAt: new Date() }),
    );
  });
});

// Private per-session notes (issue #170): the owner's own subtree, read and
// written directly. The gap the tests pin: another account — admin included
// in every branch but isSelf — can neither read nor write the subtree, and
// the shape a note may take is text and only text.
describe("the private session notes under users/{uid}/sessionNotes", () => {
  const noteRef = (uid, sessionId) => doc(nonAdmin(), `users/${uid}/sessionNotes/${sessionId}`);

  async function seedAccount(uid) {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `users/${uid}`), { registrationStatus: "approved" });
    });
  }

  async function seedSession(sessionId) {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `cmsSchedule/${sessionId}`), {
        visible: true,
        revision: 1,
      });
    });
  }

  it("allows the owner to create, read, and rewrite their own note", async () => {
    await seedAccount("attendee-1");
    await seedSession("session-1");
    await assertSucceeds(setDoc(noteRef("attendee-1", "session-1"), { text: "Ask about funding" }));
    await assertSucceeds(getDoc(noteRef("attendee-1", "session-1")));
    await assertSucceeds(
      setDoc(noteRef("attendee-1", "session-1"), { text: "Ask about funding at the Q&A" }),
    );
  });

  it("allows the owner to clear a note by deleting the document", async () => {
    await seedAccount("attendee-1");
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "users/attendee-1/sessionNotes/session-1"), {
        text: "temporary",
      });
    });
    await assertSucceeds(deleteDoc(noteRef("attendee-1", "session-1")));
  });

  it("denies another account a read, a write, or a delete", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "users/attendee-1/sessionNotes/session-1"), {
        text: "private",
      });
    });
    const other = testEnv
      .authenticatedContext("attendee-2", { email: "other@example.com", email_verified: true })
      .firestore();
    await assertFails(getDoc(doc(other, "users/attendee-1/sessionNotes/session-1")));
    await assertFails(
      setDoc(doc(other, "users/attendee-1/sessionNotes/session-1"), { text: "nope" }),
    );
    await assertFails(deleteDoc(doc(other, "users/attendee-1/sessionNotes/session-1")));
    await assertFails(getDoc(doc(anon(), "users/attendee-1/sessionNotes/session-1")));
  });

  it("denies an admin a read — the subtree is the owner's, not staff's", async () => {
    await assertFails(getDoc(doc(admin(), "users/attendee-1/sessionNotes/session-1")));
  });

  it("denies a deleted account whose ID token still names the path", async () => {
    const uid = "gone-1";
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, `users/${uid}`), { registrationStatus: "approved" });
      await setDoc(doc(db, `users/${uid}/sessionNotes/session-9`), { text: "kept" });
      await deleteDoc(doc(db, `users/${uid}`));
    });
    const note = doc(attendee(uid), `users/${uid}/sessionNotes/session-9`);
    await assertFails(getDoc(note));
    await assertFails(setDoc(note, { text: "back" }));
    await assertFails(deleteDoc(note));
  });

  it("denies a pending account a note on a real session", async () => {
    await assertFails(
      setDoc(doc(attendee("pending-1"), "users/pending-1/sessionNotes/pub"), { text: "nope" }),
    );
  });

  it("allows a speaker whose registration is still pending to keep a note", async () => {
    await assertSucceeds(
      setDoc(doc(attendee("speaker-1"), "users/speaker-1/sessionNotes/pub"), {
        text: "Ask after the talk",
      }),
    );
  });

  it("denies a note whose id is not a session", async () => {
    await seedAccount("attendee-1");
    await assertFails(setDoc(noteRef("attendee-1", "not-a-session"), { text: "unbounded" }));
  });

  it("allows a note on a session that is not visible", async () => {
    await seedAccount("attendee-1");
    await assertSucceeds(setDoc(noteRef("attendee-1", "hidden"), { text: "Still mine" }));
  });

  it("refuses a note that is not text, or text past the cap", async () => {
    await seedAccount("attendee-1");
    await seedSession("session-2");
    await assertFails(setDoc(noteRef("attendee-1", "session-2"), { body: "nope" }));
    await assertFails(setDoc(noteRef("attendee-1", "session-2"), { text: 42 }));
    await assertFails(
      setDoc(noteRef("attendee-1", "session-2"), { text: "x".repeat(10001) }),
    );
    await assertSucceeds(
      setDoc(noteRef("attendee-1", "session-2"), { text: "x".repeat(10000) }),
    );
  });

  it("refuses a note that smuggles extra fields", async () => {
    await seedAccount("attendee-1");
    await seedSession("session-3");
    await assertFails(
      setDoc(noteRef("attendee-1", "session-3"), {
        text: "fine",
        profileVisibility: "public",
      }),
    );
  });
});

// The six branches issue #17 requires pinned, plus the self-read and
// list-query shapes §3.4 calls out. The gap being closed: `attendees_only`
// used to be readable by ANY authenticated user, so a brand-new pending
// account could enumerate the whole directory.
describe("users_public directory visibility", () => {
  it("denies a pending account an attendees_only profile", async () => {
    await assertFails(
      getDoc(doc(attendee("pending-1"), "users_public/attendees-profile")),
    );
  });

  it("allows an approved attendee an attendees_only profile", async () => {
    await assertSucceeds(
      getDoc(doc(attendee("approved-1"), "users_public/attendees-profile")),
    );
  });

  it("allows a speaker (speakerId set, still pending) an attendees_only profile", async () => {
    await assertSucceeds(
      getDoc(doc(attendee("speaker-1"), "users_public/attendees-profile")),
    );
  });

  it("allows an admin an attendees_only profile", async () => {
    await assertSucceeds(getDoc(doc(admin(), "users_public/attendees-profile")));
  });

  it("allows anyone, signed out included, a public profile", async () => {
    await assertSucceeds(getDoc(doc(anon(), "users_public/public-profile")));
    await assertSucceeds(
      getDoc(doc(attendee("pending-1"), "users_public/public-profile")),
    );
  });

  it("denies a private profile to everyone but its owner and admins", async () => {
    await assertFails(getDoc(doc(anon(), "users_public/private-profile")));
    await assertFails(
      getDoc(doc(attendee("approved-1"), "users_public/private-profile")),
    );
    await assertFails(
      getDoc(doc(attendee("speaker-1"), "users_public/private-profile")),
    );
    await assertSucceeds(getDoc(doc(admin(), "users_public/private-profile")));
  });

  it("allows self-read at any visibility, even while pending", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "users_public/pending-1"), {
        uid: "pending-1",
        displayName: "pending-1",
        badges: [],
        profileVisibility: "private",
        speakerId: null,
      });
    });
    await assertSucceeds(
      getDoc(doc(attendee("pending-1"), "users_public/pending-1")),
    );
    // Restore the seeded visibility for the list-query expectations below.
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "users_public/pending-1"), {
        uid: "pending-1",
        displayName: "pending-1",
        badges: [],
        profileVisibility: "attendees_only",
        speakerId: null,
      });
    });
  });

  it("denies an unauthenticated read of an attendees_only profile", async () => {
    await assertFails(getDoc(doc(anon(), "users_public/attendees-profile")));
  });

  it("pins the directory list-query shape: the visibility filter is load-bearing", async () => {
    const publicOnly = (db) =>
      getDocs(
        query(collection(db, "users_public"), where("profileVisibility", "==", "public")),
      );
    const directory = (db) =>
      getDocs(
        query(
          collection(db, "users_public"),
          where("profileVisibility", "in", ["public", "attendees_only"]),
        ),
      );

    // Anonymous and pending clients may list public profiles only.
    await assertSucceeds(publicOnly(anon()));
    await assertSucceeds(publicOnly(attendee("pending-1")));
    await assertFails(directory(attendee("pending-1")));
    // An approved attendee may list the directory; an unfiltered list still
    // fails, because private docs would be in the result set.
    await assertSucceeds(directory(attendee("approved-1")));
    await assertFails(getDocs(collection(attendee("approved-1"), "users_public")));
  });

  it("denies every client write to users_public, admin included", async () => {
    await assertFails(
      setDoc(doc(attendee("approved-1"), "users_public/approved-1"), {
        displayName: "self-published",
      }),
    );
    await assertFails(
      setDoc(doc(admin(), "users_public/attendees-profile"), { displayName: "x" }),
    );
  });
});

// The shared personal schedule projection (issue #172). Its consent lives
// in its OWN scheduleVisibility field, never in the profile's: the gap the
// tests pin is that a public profile with no schedule consent reads as
// private here, and a stored value the rules cannot read fails closed.
describe("schedule_shares visibility", () => {
  /** Separate owners from the viewer accounts used in denial tests. */
  beforeAll(async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      for (const [uid, value] of [
        ["approved-1", "private"],
        ["share-owner-2", "attendees_only"],
        ["speaker-1", "public"],
      ]) {
        await setDoc(doc(db, `schedule_shares/${uid}`), {
          sessionIds: ["session-1", "session-2"],
          displayName: uid,
          scheduleVisibility: value,
        });
      }
      // Malformed: the field is a number, not one of the three words.
      await setDoc(doc(db, "schedule_shares/malformed-1"), {
        sessionIds: ["session-1"],
        displayName: "malformed",
        scheduleVisibility: 7,
      });
    });
  });

  it("lets the owner read their own projection at every visibility", async () => {
    for (const uid of ["approved-1", "share-owner-2", "speaker-1", "malformed-1"]) {
      await assertSucceeds(getDoc(doc(attendee(uid), `schedule_shares/${uid}`)));
    }
  });

  it("a public schedule reads to anyone, signed out included", async () => {
    await assertSucceeds(getDoc(doc(anon(), "schedule_shares/speaker-1")));
    await assertSucceeds(getDoc(doc(attendee("approved-1"), "schedule_shares/speaker-1")));
  });

  it("an attendees-only schedule reads to approved attendees and speakers, not to pending accounts or the signed out", async () => {
    await assertSucceeds(getDoc(doc(attendee("approved-1"), "schedule_shares/share-owner-2")));
    await assertSucceeds(getDoc(doc(attendee("speaker-1"), "schedule_shares/share-owner-2")));
    await assertFails(getDoc(doc(attendee("pending-1"), "schedule_shares/share-owner-2")));
    await assertFails(getDoc(doc(anon(), "schedule_shares/share-owner-2")));
  });

  it("a private schedule reads to nobody but its owner", async () => {
    await assertFails(getDoc(doc(attendee("speaker-1"), "schedule_shares/approved-1")));
    await assertFails(getDoc(doc(admin(), "schedule_shares/approved-1")));
    await assertFails(getDoc(doc(anon(), "schedule_shares/approved-1")));
  });

  it("a public profile with no schedule consent is denied — the leak the projection exists to prevent", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, "users_public/share-owner-1"), {
        displayName: "share-owner-1",
        profileVisibility: "public",
      });
      // Their saved sessions exist in the canonical store, but no
      // schedule_shares document was ever consented to.
      await setDoc(doc(db, "users/share-owner-1/bookmarks/session-1"), {
        bookmarkedAt: new Date(),
      });
    });
    // The profile is public and readable…
    await assertSucceeds(getDoc(doc(anon(), "users_public/share-owner-1")));
    // …but the schedule behind it was never consented to, so there is no
    // readable projection — a reader of the shared link sees nothing at all.
    await assertFails(getDoc(doc(anon(), "schedule_shares/share-owner-1")));
    await assertFails(getDoc(doc(attendee("approved-1"), "schedule_shares/share-owner-1")));
  });

  it("a malformed visibility reads as private — nothing is widened by accident", async () => {
    await assertFails(getDoc(doc(attendee("approved-1"), "schedule_shares/malformed-1")));
    await assertFails(getDoc(doc(attendee("pending-1"), "schedule_shares/malformed-1")));
    await assertFails(getDoc(doc(anon(), "schedule_shares/malformed-1")));
    await assertFails(getDoc(doc(admin(), "schedule_shares/malformed-1")));
  });

  it("denies every client write to schedule_shares, owner and admin included", async () => {
    await assertFails(
      setDoc(doc(attendee("approved-1"), "schedule_shares/approved-1"), {
        sessionIds: ["self-published"],
        displayName: "approved-1",
        scheduleVisibility: "public",
      }),
    );
    await assertFails(
      setDoc(doc(admin(), "schedule_shares/approved-1"), { scheduleVisibility: "public" }),
    );
  });
});

describe("users account documents", () => {
  it("allows an account owner and an admin to read the account, and nobody else", async () => {
    await assertSucceeds(getDoc(doc(attendee("pending-1"), "users/pending-1")));
    await assertSucceeds(getDoc(doc(admin(), "users/pending-1")));
    await assertFails(getDoc(doc(attendee("approved-1"), "users/pending-1")));
    await assertFails(getDoc(doc(anon(), "users/pending-1")));
  });

  it("allows the owner to update their own profile fields", async () => {
    await assertSucceeds(
      updateDoc(doc(attendee("approved-1"), "users/approved-1"), {
        displayName: "Rae Okonkwo",
        pronouns: "they/them",
        bio: "Community reporter.",
        badges: ["writer"],
        profileVisibility: "attendees_only",
        updatedAt: serverTimestamp(),
      }),
    );
  });

  it("denies a non-string value in any rendered profile field", async () => {
    for (const patch of [
      { displayName: { first: "Rae" } },
      { displayName: 42 },
      { pronouns: ["they", "them"] },
      { bio: { html: "<b>hi</b>" } },
      { organization: 7 },
      { jobTitle: ["Editor"] },
      { photoPath: 12 },
      { socialHandles: ["mastodon"] },
      { badges: "writer" },
      { updatedAt: "2026-08-21" },
    ]) {
      await assertFails(
        updateDoc(doc(attendee("pending-1"), "users/pending-1"), patch),
      );
    }
  });

  it("allows this account's photo and a default avatar, and refuses another attendee's photo", async () => {
    const ref = doc(attendee("pending-1"), "users/pending-1");
    await assertFails(updateDoc(ref, { photoPath: "profile-photos/pending-1/photo.png" }));
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), 'profile_photo_uploads/pending-1'), {
        slots: { 'fresh-id': { path: 'profile-photos/pending-1/fresh-id/photo.png',
          state: 'ready', expiresAtMs: Date.now() + 3600000 } },
      });
    });
    await assertSucceeds(updateDoc(ref, { photoPath: "profile-photos/pending-1/fresh-id/photo.png" }));
    // Expiry blocks NEW references, but must not lock an existing profile.
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), 'profile_photo_uploads/pending-1'), {
        slots: { 'fresh-id': { path: 'profile-photos/pending-1/fresh-id/photo.png',
          state: 'deleting', expiresAtMs: 0 } },
      });
    });
    await assertSucceeds(updateDoc(ref, { bio: 'Still editable' }));
    await assertFails(updateDoc(doc(attendee('pending-1'), 'profile_photo_uploads/pending-1'), { count: 0 }));
    await assertSucceeds(updateDoc(ref, { photoPath: "default-avatars/avatar-01.svg" }));
    await assertFails(updateDoc(ref, { photoPath: 'profile-photos/pending-1/fresh-id/photo.png' }));
    for (const [state, expiresAtMs] of [['ready', 0], ['uploading', Date.now() + 3600000], ['deleting', Date.now() + 3600000]]) {
      await testEnv.withSecurityRulesDisabled(async (context) => {
        await setDoc(doc(context.firestore(), 'profile_photo_uploads/pending-1'), {
          slots: { 'fresh-id': { path: 'profile-photos/pending-1/fresh-id/photo.png', state, expiresAtMs } },
        });
      });
      await assertFails(updateDoc(ref, { photoPath: 'profile-photos/pending-1/fresh-id/photo.png' }));
    }
    await assertSucceeds(updateDoc(ref, { photoPath: null }));
    await assertFails(updateDoc(ref, { photoPath: "profile-photos/approved-1/photo.png" }));
    await assertFails(updateDoc(ref, { photoPath: "profile-photos/pending-1/../../approved-1/photo.png" }));
    await assertFails(updateDoc(ref, { photoPath: "demo/speakers/marisol-reyes.webp" }));
  });

  it("allows legacy social handles to stay unchanged during edits or privacy withdrawal", async () => {
    const uid = "legacy-social";
    const legacy = Object.fromEntries(Array.from({ length: 11 }, (_, index) => [`site-${index}`, "x".repeat(513)]));
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), "users", uid), {
        displayName: "Legacy attendee", badges: [], profileVisibility: "public", socialHandles: legacy,
      });
    });
    const ref = doc(attendee(uid), "users", uid);
    await assertSucceeds(updateDoc(ref, { displayName: "Updated attendee" }));
    await assertSucceeds(updateDoc(ref, { profileVisibility: "private" }));
    const saved = (await getDoc(ref)).data();
    expect(saved.socialHandles).toEqual(legacy);
    expect(saved.profileVisibility).toBe("private");
    await assertFails(updateDoc(ref, { socialHandles: { ...legacy, extra: "new" } }));
    await assertSucceeds(updateDoc(ref, { socialHandles: { site: "valid" } }));
  });

  it("bounds profile text and every social handle entry on direct SDK writes", async () => {
    const ref = doc(attendee("pending-1"), "users/pending-1");
    for (const [field, max] of Object.entries({
      displayName: 160, pronouns: 80, bio: 2000, organization: 200, jobTitle: 200,
    })) {
      await assertSucceeds(updateDoc(ref, { [field]: "a".repeat(max) }));
      await assertFails(updateDoc(ref, { [field]: "a".repeat(max + 1) }));
      await assertSucceeds(updateDoc(ref, { [field]: "Rae" }));
    }
    const handles = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`site-${i}`, "x".repeat(512)]));
    await assertSucceeds(updateDoc(ref, { socialHandles: handles }));
    // Overflow in the last slot must be checked too.
    await assertFails(updateDoc(ref, { socialHandles: { ...handles, "site-9": "x".repeat(513) } }));
    for (const invalid of [
      { ...handles, extra: "x" }, { ["k".repeat(65)]: "x" },
      { site: "x".repeat(513) }, { site: { url: "x" } },
    ]) await assertFails(updateDoc(ref, { socialHandles: invalid }));
    await assertSucceeds(updateDoc(ref, { socialHandles: { ["k".repeat(64)]: "x" } }));
    await assertSucceeds(updateDoc(ref, { socialHandles: {} }));
    const prefix = "profile-photos/pending-1/bounded/";
    for (const [length, verdict] of [[512, assertSucceeds], [513, assertFails]]) {
      const path = prefix + "a".repeat(length - prefix.length);
      await testEnv.withSecurityRulesDisabled(async (context) => {
        await setDoc(doc(context.firestore(), "profile_photo_uploads/pending-1"), {
          slots: { bounded: { path, state: "ready", expiresAtMs: Date.now() + 3600000 } },
        });
      });
      await verdict(updateDoc(ref, { photoPath: path }));
    }
    await assertSucceeds(updateDoc(ref, { photoPath: null }));
  });

  it("allows the same fields with the right types", async () => {
    await assertSucceeds(
      updateDoc(doc(attendee("pending-1"), "users/pending-1"), {
        displayName: "Rae",
        pronouns: "they/them",
        bio: "Reporter",
        organization: "The Weekly",
        jobTitle: "Editor",
        photoPath: null,
        socialHandles: { mastodon: "@rae@example.social" },
        badges: ["writer"],
        updatedAt: serverTimestamp(),
      }),
    );
  });

  it("caps the badges list length even though rules cannot check ids against config/badges", async () => {
    // Real per-event badge counts are nowhere near this; the cap exists only
    // to bound the one write path that has no config to validate against.
    const tooMany = Array.from({ length: 41 }, (_, i) => `badge-${i}`);
    await assertFails(
      updateDoc(doc(attendee("pending-1"), "users/pending-1"), { badges: tooMany }),
    );
    await assertSucceeds(
      updateDoc(doc(attendee("pending-1"), "users/pending-1"), {
        badges: tooMany.slice(0, 40),
      }),
    );
  });

  it("denies a badges list with a duplicate id", async () => {
    await assertFails(
      updateDoc(doc(attendee("pending-1"), "users/pending-1"), {
        badges: ["writer", "writer"],
      }),
    );
  });

  it("denies a move to public visibility while config/features.publicAttendeeProfiles is off", async () => {
    await setPublicProfilesFeature(false);
    await assertFails(
      updateDoc(doc(attendee("pending-1"), "users/pending-1"), {
        profileVisibility: "public",
      }),
    );
  });

  it("allows a move to public visibility once the operator turns the feature on", async () => {
    await setPublicProfilesFeature(true);
    await assertSucceeds(
      updateDoc(doc(attendee("pending-1"), "users/pending-1"), {
        profileVisibility: "public",
      }),
    );
    await setPublicProfilesFeature(false);
  });

  it("keeps an already-public profile editable after the feature is turned off", async () => {
    await setPublicProfilesFeature(true);
    await assertSucceeds(
      updateDoc(doc(attendee("speaker-1"), "users/speaker-1"), {
        profileVisibility: "public",
      }),
    );
    await setPublicProfilesFeature(false);
    // The stored value stays `public`; editing other fields must still work,
    // and switching away from public must too.
    await assertSucceeds(
      updateDoc(doc(attendee("speaker-1"), "users/speaker-1"), { bio: "Still here." }),
    );
    await assertSucceeds(
      updateDoc(doc(attendee("speaker-1"), "users/speaker-1"), {
        profileVisibility: "attendees_only",
      }),
    );
  });

  it("denies a self-update that touches the server-owned registrationStatus", async () => {
    await assertFails(
      updateDoc(doc(attendee("pending-1"), "users/pending-1"), {
        registrationStatus: "approved",
      }),
    );
    await assertFails(
      updateDoc(doc(attendee("pending-1"), "users/pending-1"), {
        displayName: "Sneaky",
        registrationStatus: "approved",
      }),
    );
  });

  it("allows the first profile language selection for its owner only", async () => {
    const uid = "registration-language-owner";
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, "users", uid), { displayName: "", profileVisibility: "private" });
      await setDoc(doc(db, "config/event"), { contentLanguages: { default: "en", available: ["en", "es"] } }, { merge: true });
    });
    const ref = doc(attendee(uid), "users", uid);
    await assertFails(updateDoc(doc(attendee("pending-1"), "users", uid), { displayName: "Visitor", registrationLanguage: "es" }));
    await assertFails(updateDoc(ref, { displayName: "Visitor", registrationLanguage: "fr" }));
    await assertSucceeds(updateDoc(ref, { displayName: "Visitor", registrationLanguage: "es" }));
    await assertFails(updateDoc(ref, { registrationLanguage: "en" }));
    await assertSucceeds(updateDoc(ref, { bio: "Profile edit" }));
  });

  it("denies a self-update that touches the server-owned speakerId", async () => {
    await assertFails(
      updateDoc(doc(attendee("pending-1"), "users/pending-1"), {
        speakerId: "spk-9",
      }),
    );
  });

  it("denies self-updates to the other server-owned fields", async () => {
    for (const patch of [
      { approvalSource: "admin" },
      { role: "admin" },
      { email: "someone-else@example.com" },
      // The seeded value is true, so flip it — a write that changes nothing
      // affects no keys and is a permitted no-op.
      { profileComplete: false },
      { uid: "someone-else" },
    ]) {
      await assertFails(
        updateDoc(doc(attendee("pending-1"), "users/pending-1"), patch),
      );
    }
  });

  it("denies an invalid profileVisibility and a non-list badges field", async () => {
    await assertFails(
      updateDoc(doc(attendee("pending-1"), "users/pending-1"), {
        profileVisibility: "everyone",
      }),
    );
    await assertFails(
      updateDoc(doc(attendee("pending-1"), "users/pending-1"), {
        badges: "writer",
      }),
    );
  });

  it("denies writing another attendee's account document", async () => {
    await assertFails(
      updateDoc(doc(attendee("approved-1"), "users/pending-1"), {
        displayName: "Not mine",
      }),
    );
    await assertFails(
      updateDoc(doc(admin(), "users/pending-1"), { displayName: "Not mine" }),
    );
  });

  it("denies client account creation and deletion (the auth trigger owns both)", async () => {
    const db = testEnv
      .authenticatedContext("brand-new", {
        email: "brand-new@example.com",
        email_verified: true,
      })
      .firestore();
    await assertFails(
      setDoc(doc(db, "users/brand-new"), {
        uid: "brand-new",
        registrationStatus: "approved",
        profileVisibility: "public",
        badges: [],
      }),
    );
    await assertFails(deleteDoc(doc(attendee("pending-1"), "users/pending-1")));
    await assertFails(deleteDoc(doc(admin(), "users/pending-1")));
  });
});

// Registration state is server-owned (issue #32). The state
// machine lives in Cloud Functions — the claim path, the entitlement
// recomputation trigger, and the admin approve/revoke endpoints — and these
// are the pins that say a client cannot short-circuit any of it by writing
// the two fields directly. The self-edit allowlist denies them by OMISSION
// (firestore.rules editsOnlySelfProfileFields), which is exactly the kind of
// rule a later edit could widen without noticing, so every value in the
// vocabulary is pinned rather than one representative.
describe("registration state stays server-owned (issue #32)", () => {
  it("denies a self-update to EVERY registrationStatus value", async () => {
    // Each value is written to an account NOT already holding it: a write
    // that changes nothing affects no keys and is a permitted no-op, so
    // pinning `pending` on the pending account would pin nothing.
    for (const [uid, status] of [
      ["approved-1", "pending"],
      ["pending-1", "ticketed"],
      ["pending-1", "approved"],
      ["pending-1", "revoked"],
    ]) {
      await assertFails(
        updateDoc(doc(attendee(uid), `users/${uid}`), { registrationStatus: status }),
      );
    }
  });

  it("denies a self-update to EVERY approvalSource value", async () => {
    // Both seeded accounts carry `approvalSource: null`, so the two values a
    // client could gain anything by writing are the two pinned here.
    for (const source of ["admin", "ticket"]) {
      await assertFails(
        updateDoc(doc(attendee("pending-1"), "users/pending-1"), {
          approvalSource: source,
        }),
      );
    }
  });

  it("denies smuggling either field alongside a legitimate profile edit", async () => {
    await assertFails(
      updateDoc(doc(attendee("pending-1"), "users/pending-1"), {
        bio: "A perfectly ordinary bio.",
        registrationStatus: "approved",
        approvalSource: "admin",
      }),
    );
    // The same edit without the two server-owned keys is allowed, so the
    // denial above is about those keys and not about the write shape.
    await assertSucceeds(
      updateDoc(doc(attendee("pending-1"), "users/pending-1"), {
        bio: "A perfectly ordinary bio.",
      }),
    );
  });

  it("denies a full-document set that would rewrite the registration fields", async () => {
    await assertFails(
      setDoc(doc(attendee("pending-1"), "users/pending-1"), {
        uid: "pending-1",
        displayName: "pending-1",
        profileVisibility: "attendees_only",
        badges: [],
        registrationStatus: "approved",
        approvalSource: "admin",
      }),
    );
  });

  it("denies an ADMIN client writing registration state from the browser", async () => {
    // The admin approve/revoke path is an endpoint (users/approval.cjs), not
    // a client write: an admin's browser has no more write access to a
    // registration field than an attendee's does.
    await assertFails(
      updateDoc(doc(admin(), "users/pending-1"), {
        registrationStatus: "approved",
        approvalSource: "admin",
      }),
    );
    await assertFails(
      updateDoc(doc(admin(), "users/pending-1"), { registrationStatus: "revoked" }),
    );
  });

  it("denies revoking somebody else's access from another attendee's session", async () => {
    await assertFails(
      updateDoc(doc(attendee("approved-1"), "users/pending-1"), {
        registrationStatus: "revoked",
      }),
    );
  });
});
// The canonical speaker store and its one-way projection (ADR 0001, decision 8;
// issue #20). The property under test: everything that would let a client
// break a reference outside the transaction that owns it is denied — and
// the canonical document's pipeline fields (email, inviteToken, uid) never
// reach a non-admin at all.
describe("speakers canonical store and speakers_public projection (ADR 0001, decision 8)", () => {
  beforeAll(async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      const canonical = {
        firstName: "Demo",
        lastName: "Speaker",
        slug: "demo-speaker",
        email: "speaker@example.com",
        inviteToken: "tok_secret",
        status: "approved",
        uid: "speaker-1",
        approvedAt: new Date(),
        discussionPoints: {
          text: "Private preparation notes.",
          revision: 1,
          requestId: "request_12345678",
          submittedAt: new Date(),
          notification: { state: "accepted" },
        },
      };
      await setDoc(doc(db, "speakers/spk-1"), canonical);
      await setDoc(doc(db, "speakers_public/spk-1"), {
        speakerId: "spk-1",
        ...buildPublicSpeaker(canonical),
      });
    });
  });

  it("denies the canonical speaker document to anonymous and non-admin clients", async () => {
    await assertFails(getDoc(doc(anon(), "speakers/spk-1")));
    await assertFails(getDoc(doc(nonAdmin(), "speakers/spk-1")));
    // Not even the linked speaker reads their own canonical record: the
    // invite token and the users.speakerId link half live on it.
    await assertFails(getDoc(doc(attendee("speaker-1"), "speakers/spk-1")));
    await assertFails(getDocs(collection(anon(), "speakers")));
  });

  it("allows an admin to read speakers, for the list and the session typeahead", async () => {
    await assertSucceeds(getDoc(doc(admin(), "speakers/spk-1")));
    await assertSucceeds(getDocs(collection(admin(), "speakers")));
  });

  it("denies every client write to speakers, admin included", async () => {
    // Every write is a Cloud Function (createSpeaker / updateSpeaker /
    // deleteSpeaker / the invite transaction) — that is what makes §4.3's
    // seams transactional rather than advisory.
    await assertFails(setDoc(doc(admin(), "speakers/spk-2"), { firstName: "New" }));
    await assertFails(updateDoc(doc(admin(), "speakers/spk-1"), { status: "removed" }));
    await assertFails(updateDoc(doc(admin(), "speakers/spk-1"), { uid: "attendee-1" }));
    await assertFails(updateDoc(doc(attendee("speaker-1"), "speakers/spk-1"), {
      discussionPoints: { text: "Direct owner write.", revision: 2 },
    }));
    await assertFails(deleteDoc(doc(admin(), "speakers/spk-1")));
    await assertFails(setDoc(doc(nonAdmin(), "speakers/spk-1"), { firstName: "Hijacked" }));
  });

  it("lets the ticket holder read their own registration answers, never another's, and refuses every client write", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "ticket_answers/t-ada"), { ticketId: "t-ada", uid: "attendee-ada", answers: { accessNeeds: "Step-free stage." } });
      await setDoc(doc(ctx.firestore(), "ticket_answers/t-unclaimed"), { ticketId: "t-unclaimed", uid: null, answers: {} });
    });
    await assertSucceeds(getDoc(doc(attendee("attendee-ada"), "ticket_answers/t-ada")));
    await assertFails(getDoc(doc(attendee("attendee-bo"), "ticket_answers/t-ada")));
    await assertFails(getDoc(doc(attendee("attendee-bo"), "ticket_answers/t-unclaimed")));
    await assertFails(getDoc(doc(anon(), "ticket_answers/t-ada")));
    await assertFails(getDocs(collection(attendee("attendee-ada"), "ticket_answers")));
    await assertSucceeds(getDoc(doc(admin(), "ticket_answers/t-ada")));
    await assertFails(setDoc(doc(attendee("attendee-ada"), "ticket_answers/t-ada"), { uid: "attendee-ada", answers: {} }));
    await assertFails(setDoc(doc(admin(), "ticket_answers/t-ada"), { uid: "attendee-ada", answers: {} }));
  });

  it("keeps a speaker's logistics from everyone but staff, the speaker included, and refuses every client write", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "speaker_logistics/spk-1"), { speakerId: "spk-1", travel: "Train", accessNeeds: "Step-free stage", avNeeds: null });
    });
    await assertFails(getDoc(doc(anon(), "speaker_logistics/spk-1")));
    await assertFails(getDoc(doc(nonAdmin(), "speaker_logistics/spk-1")));
    await assertFails(getDoc(doc(attendee("speaker-1"), "speaker_logistics/spk-1")));
    await assertSucceeds(getDoc(doc(admin(), "speaker_logistics/spk-1")));
    await assertFails(setDoc(doc(admin(), "speaker_logistics/spk-1"), { travel: "Car" }));
    await assertFails(setDoc(doc(attendee("speaker-1"), "speaker_logistics/spk-1"), { travel: "Car" }));
  });

  it("keeps a published event's meeting link from everyone but staff, and refuses every client write", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "cmsEvents/webinar"), { title: "Webinar", visible: true });
      await setDoc(doc(ctx.firestore(), "event_private/webinar"), { joinUrl: "https://example.org/meet", joinNotes: null, revision: 1 });
    });
    await assertSucceeds(getDoc(doc(anon(), "cmsEvents/webinar")));
    for (const db of [anon(), nonAdmin(), attendee("attendee-ada")]) {
      await assertFails(getDoc(doc(db, "event_private/webinar")));
      await assertFails(getDocs(collection(db, "event_private")));
    }
    await assertSucceeds(getDoc(doc(admin(), "event_private/webinar")));
    // The event list marks an event that has no link.
    await assertSucceeds(getDocs(collection(admin(), "event_private")));
    await assertFails(setDoc(doc(admin(), "event_private/webinar"), { joinUrl: "https://example.org/other" }));
  });

  it("allows anyone to read the public projection", async () => {
    const projected = await assertSucceeds(getDoc(doc(anon(), "speakers_public/spk-1")));
    expect(projected.data()).not.toHaveProperty("discussionPoints");
    await assertSucceeds(getDoc(doc(nonAdmin(), "speakers_public/spk-1")));
    await assertSucceeds(getDocs(collection(anon(), "speakers_public")));
  });

  it("denies every client write to the projection, admin included", async () => {
    await assertFails(setDoc(doc(admin(), "speakers_public/spk-1"), { displayName: "Edited" }));
    await assertFails(setDoc(doc(anon(), "speakers_public/spk-9"), { displayName: "Injected" }));
    await assertFails(deleteDoc(doc(admin(), "speakers_public/spk-1")));
  });
});

// Invitations (issue #21). The deny-all loop
// above already covers the generic case; these pin the two properties that
// make the collection safe to key by token digest — nobody can enumerate
// outstanding invitations, and nobody can mint one from a client.
describe("speaker invitations stay server-only (issue #21)", () => {
  const tokenHash = "a".repeat(64);

  beforeAll(async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `speaker_invites/${tokenHash}`), {
        speakerId: "spk-1",
        email: "speaker@example.com",
        status: "pending",
        expiresAt: new Date(Date.now() + 86_400_000),
      });
    });
  });

  it("denies reading an invitation, admin included — including a list query", async () => {
    // An admin reads invite STATE through listSpeakerInvites, which never
    // returns the document id; the id is the digest of a live token.
    await assertFails(getDoc(doc(anon(), `speaker_invites/${tokenHash}`)));
    await assertFails(getDoc(doc(nonAdmin(), `speaker_invites/${tokenHash}`)));
    await assertFails(getDoc(doc(admin(), `speaker_invites/${tokenHash}`)));
    await assertFails(getDocs(collection(admin(), "speaker_invites")));
  });

  it("denies minting, accepting, or deleting an invitation from a client", async () => {
    await assertFails(setDoc(doc(anon(), `speaker_invites/${"b".repeat(64)}`), { speakerId: "spk-1" }));
    await assertFails(setDoc(doc(admin(), `speaker_invites/${"b".repeat(64)}`), { speakerId: "spk-1" }));
    await assertFails(updateDoc(doc(admin(), `speaker_invites/${tokenHash}`), { status: "accepted" }));
    await assertFails(deleteDoc(doc(admin(), `speaker_invites/${tokenHash}`)));
  });
});

describe("session materials (issue #23)", () => {
  beforeAll(async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, "session_materials/m1"), {
        sessionId: "pub",
        type: "link",
        url: "https://example.org/embargoed-deck",
        filename: "Slide deck",
        reviewStatus: "approved",
        submittedBySpeakerId: null,
      });
      await setDoc(doc(db, "session_materials_public/m1"), {
        sessionId: "pub",
        type: "link",
        filename: "Slide deck",
        reviewStatus: "approved",
      });
    });
  });

  it("denies every client read of the canonical server-only collection, admin included", async () => {
    await assertFails(getDoc(doc(anon(), "session_materials/m1")));
    await assertFails(getDoc(doc(nonAdmin(), "session_materials/m1")));
    await assertFails(getDoc(doc(admin(), "session_materials/m1")));
  });

  it("denies every client write to the canonical collection, admin included", async () => {
    await assertFails(
      setDoc(doc(admin(), "session_materials/m1"), { reviewStatus: "rejected" }),
    );
  });

  it("allows anonymous read of the approved-materials public projection", async () => {
    await assertSucceeds(getDoc(doc(anon(), "session_materials_public/m1")));
  });

  it("denies every client write to the public projection, admin included", async () => {
    await assertFails(
      setDoc(doc(admin(), "session_materials_public/m1"), { filename: "Renamed" }),
    );
    await assertFails(
      setDoc(doc(nonAdmin(), "session_materials_public/m1"), { filename: "Renamed" }),
    );
  });
});

describe("sessionBookmarks aggregate", () => {
  beforeAll(async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "sessionBookmarks/session-1"), { count: 3 });
    });
  });

  it("allows anyone, including anonymous, to read the aggregate count", async () => {
    await assertSucceeds(getDoc(doc(anon(), "sessionBookmarks/session-1")));
    await assertSucceeds(getDoc(doc(nonAdmin(), "sessionBookmarks/session-1")));
  });

  it("denies all client writes, admin included", async () => {
    await assertFails(setDoc(doc(admin(), "sessionBookmarks/session-1"), { count: 99 }));
    await assertFails(setDoc(doc(nonAdmin(), "sessionBookmarks/session-1"), { count: 99 }));
  });
});

// Issue #28: live-updates admin form + feedback inbox. Issue #200: each row
// names its audience, and the rules, not the card, decide who reads it.
describe("live_updates dashboard feed", () => {
  // One row per audience, plus a row written before the audience field
  // existed. The pinned speaker row is what the card's pinned query would
  // reach first, so it is the row a leak would show.
  const ROWS = {
    "lu-everyone": { audience: "everyone", pinned: false },
    "lu-attendees": { audience: "attendees", pinned: false },
    "lu-speakers": { audience: "speakers", pinned: true },
    "lu-legacy": { pinned: false },
    "lu-unknown": { audience: "staff", pinned: false },
  };

  beforeAll(async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      for (const [id, fields] of Object.entries(ROWS)) {
        await setDoc(doc(ctx.firestore(), `live_updates/${id}`), {
          message: `Row ${id}.`,
          category: null,
          postedAt: new Date(),
          updatedAt: new Date(),
          ...fields,
        });
      }
    });
  });

  /** The card's two queries, with the audience predicate the client sends. */
  function recentQuery(db, audiences) {
    return query(
      collection(db, "live_updates"),
      where("audience", "in", audiences),
      orderBy("postedAt", "desc"),
      limit(20),
    );
  }
  function pinnedQuery(db, audiences) {
    return query(
      collection(db, "live_updates"),
      where("pinned", "==", true),
      where("audience", "in", audiences),
      orderBy("postedAt", "desc"),
      limit(100),
    );
  }

  it("lets anyone, signed out included, read a row for everyone", async () => {
    await assertSucceeds(getDoc(doc(anon(), "live_updates/lu-everyone")));
    await assertSucceeds(getDoc(doc(attendee("pending-1"), "live_updates/lu-everyone")));
    await assertSucceeds(getDocs(recentQuery(anon(), ["everyone"])));
    await assertSucceeds(getDocs(pinnedQuery(anon(), ["everyone"])));
  });

  it("denies a signed-out reader a speaker-only row, by id and by query", async () => {
    await assertFails(getDoc(doc(anon(), "live_updates/lu-speakers")));
    await assertFails(getDocs(recentQuery(anon(), ["everyone", "speakers"])));
    await assertFails(getDocs(pinnedQuery(anon(), ["speakers"])));
    // A query that asks for no audience at all could return any row.
    await assertFails(getDocs(query(collection(anon(), "live_updates"), limit(20))));
  });

  it("denies a plain approved attendee a speaker-only row, by id and by query", async () => {
    const db = attendee("approved-1");
    await assertFails(getDoc(doc(db, "live_updates/lu-speakers")));
    await assertFails(getDocs(recentQuery(db, ["everyone", "attendees", "speakers"])));
    await assertFails(getDocs(pinnedQuery(db, ["everyone", "attendees", "speakers"])));
    await assertFails(getDocs(query(collection(db, "live_updates"), limit(20))));
  });

  it("lets an approved attendee read rows for attendees, with the matching predicate", async () => {
    const db = attendee("approved-1");
    await assertSucceeds(getDoc(doc(db, "live_updates/lu-attendees")));
    await assertSucceeds(getDocs(recentQuery(db, ["everyone", "attendees"])));
    await assertSucceeds(getDocs(pinnedQuery(db, ["everyone", "attendees"])));
  });

  it("denies a signed-in account that is not approved the attendee rows", async () => {
    const db = attendee("pending-1");
    await assertFails(getDoc(doc(db, "live_updates/lu-attendees")));
    await assertFails(getDoc(doc(db, "live_updates/lu-speakers")));
    await assertFails(getDocs(recentQuery(db, ["everyone", "attendees"])));
    await assertFails(getDoc(doc(anon(), "live_updates/lu-attendees")));
  });

  it("lets a speaker read every audience, whatever their registration state", async () => {
    const db = attendee("speaker-1");
    for (const id of ["lu-everyone", "lu-attendees", "lu-speakers"]) {
      await assertSucceeds(getDoc(doc(db, `live_updates/${id}`)));
    }
    await assertSucceeds(getDocs(recentQuery(db, ["everyone", "attendees", "speakers"])));
    await assertSucceeds(getDocs(pinnedQuery(db, ["everyone", "attendees", "speakers"])));
  });

  it("lets a removed speaker read attendee rows but not speaker rows", async () => {
    const db = attendee("removed-speaker-1");
    await assertSucceeds(getDoc(doc(db, "live_updates/lu-attendees")));
    await assertSucceeds(getDocs(recentQuery(db, ["everyone", "attendees"])));
    await assertFails(getDoc(doc(db, "live_updates/lu-speakers")));
    await assertFails(getDocs(pinnedQuery(db, ["everyone", "attendees", "speakers"])));
  });

  it("refuses attendee rows to a removed speaker whose account staff revoked", async () => {
    const db = attendee("revoked-removed-speaker-1");
    await assertFails(getDoc(doc(db, "live_updates/lu-attendees")));
    await assertSucceeds(getDoc(doc(db, "live_updates/lu-everyone")));
  });

  it("fails closed on a row with no audience or an unknown one: only admins read it", async () => {
    for (const id of ["lu-legacy", "lu-unknown"]) {
      await assertFails(getDoc(doc(anon(), `live_updates/${id}`)));
      await assertFails(getDoc(doc(attendee("approved-1"), `live_updates/${id}`)));
      await assertFails(getDoc(doc(attendee("speaker-1"), `live_updates/${id}`)));
      await assertSucceeds(getDoc(doc(admin(), `live_updates/${id}`)));
      await assertSucceeds(getDoc(doc(staff(), `live_updates/${id}`)));
    }
  });

  it("lets either admin tier list every row with no predicate, for the admin page", async () => {
    await assertSucceeds(getDocs(query(collection(admin(), "live_updates"))));
    await assertSucceeds(getDocs(query(collection(staff(), "live_updates"))));
  });

  it("denies all client writes, admin included — only saveLiveUpdate/deleteLiveUpdate (Admin SDK) write it", async () => {
    await assertFails(setDoc(doc(admin(), "live_updates/lu-everyone"), { message: "hacked" }));
    await assertFails(setDoc(doc(nonAdmin(), "live_updates/lu-everyone"), { message: "hacked" }));
    await assertFails(setDoc(doc(attendee("speaker-1"), "live_updates/lu-new"), { message: "hacked", audience: "everyone" }));
    await assertFails(deleteDoc(doc(admin(), "live_updates/lu-everyone")));
  });
});

describe("site-wide announcements", () => {
  beforeAll(async () => {
    const now = Date.now();
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, "announcements/a1"), {
        message: "Use the east entrance.",
        level: "info",
        startsAt: new Date(now - 60_000),
        endsAt: new Date(now + 60_000),
      });
      await setDoc(doc(db, "announcements/later"), {
        message: "Doors open at noon.",
        level: "info",
        startsAt: new Date(now + 3_600_000),
        endsAt: new Date(now + 7_200_000),
      });
      await setDoc(doc(db, "announcements/ended"), {
        message: "Yesterday's notice.",
        level: "info",
        startsAt: new Date(now - 7_200_000),
        endsAt: new Date(now - 60_000),
      });
      await setDoc(doc(db, "announcements_public/current"), {
        announcements: [{ id: "a1", message: "Use the east entrance." }],
      });
      await setDoc(doc(db, "announcements_public/other"), {
        announcements: [{ id: "secret", message: "Not yet." }],
      });
    });
  });

  it("allows anyone to read one active canonical row", async () => {
    await assertSucceeds(getDoc(doc(anon(), "announcements/a1")));
    await assertSucceeds(getDoc(doc(nonAdmin(), "announcements/a1")));
  });

  it("denies an anonymous read of a scheduled or ended row, and an unfiltered list", async () => {
    await assertFails(getDoc(doc(anon(), "announcements/later")));
    await assertFails(getDoc(doc(anon(), "announcements/ended")));
    await assertFails(getDocs(collection(anon(), "announcements")));
  });

  it("allows anyone to read the public projection and no other document in that collection", async () => {
    await assertSucceeds(getDoc(doc(anon(), "announcements_public/current")));
    await assertFails(getDoc(doc(anon(), "announcements_public/other")));
    await assertFails(getDocs(collection(anon(), "announcements_public")));
    await assertFails(setDoc(doc(anon(), "announcements_public/current"), { announcements: [] }));
  });

  it("allows an admin or a staff member to read a scheduled row and list every row", async () => {
    await assertSucceeds(getDoc(doc(admin(), "announcements/later")));
    await assertSucceeds(getDoc(doc(staff(), "announcements/ended")));
    await assertSucceeds(getDocs(collection(admin(), "announcements")));
  });

  it("denies every client write, admin included", async () => {
    await assertFails(setDoc(doc(admin(), "announcements/a1"), { message: "changed" }));
    await assertFails(setDoc(doc(nonAdmin(), "announcements/a2"), { message: "new" }));
    await assertFails(deleteDoc(doc(admin(), "announcements/a1")));
  });
});

describe("feedback inbox", () => {
  beforeAll(async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "feedback/f1"), {
        message: "The registration link 404s.",
        email: null,
        category: "bug",
        status: "new",
        createdAt: new Date(),
      });
    });
  });

  it("allows admin read of a submission but no one else", async () => {
    await assertSucceeds(getDoc(doc(admin(), "feedback/f1")));
    await assertFails(getDoc(doc(nonAdmin(), "feedback/f1")));
    await assertFails(getDoc(doc(anon(), "feedback/f1")));
  });

  it("denies all client writes, admin included — submitFeedback/updateFeedbackStatus (Admin SDK) write it", async () => {
    await assertFails(setDoc(doc(anon(), "feedback/f2"), { message: "spam" }));
    await assertFails(setDoc(doc(admin(), "feedback/f1"), { status: "reviewed" }));
  });
});

describe("feedback_rate_limits stays deny-all", () => {
  it("denies all access, admin included", async () => {
    await assertFails(getDoc(doc(anon(), "feedback_rate_limits/h1")));
    await assertFails(getDoc(doc(admin(), "feedback_rate_limits/h1")));
    await assertFails(setDoc(doc(admin(), "feedback_rate_limits/h1"), { requests: [] }));
  });
});

// Contact form (issue #2099): the message reaches the organizers by email;
// its row and rate-limit slot are server-only.
describe("contact_messages and contact_rate_limits stay deny-all", () => {
  it("denies all access, admin included", async () => {
    for (const path of ["contact_messages/k1", "contact_rate_limits/h1"]) {
      await assertFails(getDoc(doc(anon(), path)));
      await assertFails(getDoc(doc(admin(), path)));
      await assertFails(setDoc(doc(admin(), path), { message: "x" }));
    }
  });
});

// Event sign-ups (issue #683): names, addresses and cancel tokens.
describe("event sign-up records stay deny-all", () => {
  it("denies all access, admin included", async () => {
    for (const path of ["event_signups/s1", "event_signup_rate_limits/h1", "event_email_subscribers/p1", "event_email_requests/p1", "event_email_rate_limits/h1", "retention_notices/webinar"]) {
      await assertFails(getDoc(doc(anon(), path)));
      await assertFails(getDoc(doc(admin(), path)));
      await assertFails(setDoc(doc(admin(), path), { registered: 0 }));
    }
  });
});

it("shows staff the number of sign-ups of an event, and nobody else", async () => {
  const total = "event_signup_totals/webinar";
  await testEnv.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), total), { registered: 12 }));
  for (const db of [anon(), nonAdmin(), attendee("attendee-ada")]) {
    await assertFails(getDoc(doc(db, total)));
    await assertFails(getDocs(collection(db, "event_signup_totals")));
  }
  await assertSucceeds(getDocs(collection(admin(), "event_signup_totals")));
  await assertFails(setDoc(doc(admin(), total), { registered: 0 }));
});

// Change requests (issue #188). Admins of either tier read them through the
// admin page's listener; no client writes them, admin included, because
// every write must commit with its admin_logs row on the server. The
// requester cannot read their own request back.
describe("change requests", () => {
  beforeAll(async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "change_requests/cr1"), {
        message: "The travel page lists the wrong hotel.",
        page: "/travel",
        status: "new",
        uid: "attendee-1",
        email: "attendee@example.com",
        createdAt: new Date(),
        updatedAt: null,
        updatedBy: null,
      });
    });
  });

  it("an operator and a staff admin can get a request and list them all", async () => {
    for (const db of [admin(), staff()]) {
      await assertSucceeds(getDoc(doc(db, "change_requests/cr1")));
      await assertSucceeds(getDocs(collection(db, "change_requests")));
    }
  });

  it("a non-admin, the requester included, and an anonymous client cannot get or list them", async () => {
    // nonAdmin() is attendee-1, the uid on the request. Issue #330 keeps
    // this: the requester reads progress through listMyChangeRequests,
    // which answers a requester-safe copy, never the document itself
    // (it holds staff addresses and email delivery records).
    for (const db of [nonAdmin(), attendee("approved-1"), anon()]) {
      await assertFails(getDoc(doc(db, "change_requests/cr1")));
      await assertFails(getDocs(collection(db, "change_requests")));
      await assertFails(
        getDocs(query(collection(db, "change_requests"), where("uid", "==", "attendee-1"))),
      );
    }
  });

  it("no client creates, changes, or removes a request, admin of either tier included", async () => {
    const request = {
      message: "Forged.",
      page: null,
      status: "new",
      uid: "attendee-1",
      email: "attendee@example.com",
      createdAt: new Date(),
    };
    for (const db of [admin(), staff(), nonAdmin(), anon()]) {
      await assertFails(setDoc(doc(db, "change_requests/forged"), request));
      await assertFails(updateDoc(doc(db, "change_requests/cr1"), { status: "done" }));
      await assertFails(setDoc(doc(db, "change_requests/cr1"), { status: "done" }, { merge: true }));
      await assertFails(deleteDoc(doc(db, "change_requests/cr1")));
    }
  });

  it("the rate limit store is closed to every client, the account it counts included", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "change_request_rate_limits/attendee-1"), {
        requests: [Date.now()],
        updatedAt: new Date(),
      });
    });
    for (const db of [admin(), staff(), nonAdmin(), anon()]) {
      await assertFails(getDoc(doc(db, "change_request_rate_limits/attendee-1")));
      await assertFails(getDocs(collection(db, "change_request_rate_limits")));
      await assertFails(setDoc(doc(db, "change_request_rate_limits/attendee-1"), { requests: [] }));
      await assertFails(deleteDoc(doc(db, "change_request_rate_limits/attendee-1")));
    }
  });
});

describe("sessionReactions aggregate", () => {
  beforeAll(async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "sessionReactions/session-1"), {
        counts: { "👍": 2, "❤️": 0, "🎉": 0, "💡": 0, "👏": 0 },
      });
    });
  });

  it("allows anyone, including anonymous, to read the aggregate counts", async () => {
    await assertSucceeds(getDoc(doc(anon(), "sessionReactions/session-1")));
    await assertSucceeds(getDoc(doc(nonAdmin(), "sessionReactions/session-1")));
  });

  it("denies all client writes, admin included", async () => {
    await assertFails(setDoc(doc(admin(), "sessionReactions/session-1"), { counts: {} }));
    await assertFails(setDoc(doc(nonAdmin(), "sessionReactions/session-1"), { counts: {} }));
  });
});

describe("the private sessionReactions/{sessionId}/users dedup subcollection", () => {
  it("allows a user to read their own reaction doc, denies everyone else", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "sessionReactions/session-1/users/attendee-1"), {
        emoji: "👍",
        reactedAt: new Date(),
      });
    });
    await assertSucceeds(getDoc(doc(nonAdmin(), "sessionReactions/session-1/users/attendee-1")));
    await assertFails(getDoc(doc(anon(), "sessionReactions/session-1/users/attendee-1")));
    const other = testEnv
      .authenticatedContext("attendee-2", { email: "other@example.com", email_verified: true })
      .firestore();
    await assertFails(getDoc(doc(other, "sessionReactions/session-1/users/attendee-1")));
  });

  it("denies all client writes to the reaction dedup subcollection, owner included", async () => {
    await assertFails(
      setDoc(doc(nonAdmin(), "sessionReactions/session-1/users/attendee-1"), {
        emoji: "👍",
        reactedAt: new Date(),
      }),
    );
  });
});

/** Flip config/features.customBadges (server-owned: rules-disabled). */
async function setCustomBadgesFeature(enabled) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), "config/features"), {
      attendeeDirectory: true,
      publicAttendeeProfiles: false,
      customBadges: enabled,
    });
  });
}

// Free-text custom badges (issue #176, ADR 0011). Additions and changes go
// through the saveOwnCustomBadges function, which reads the current policy
// and the account's removal decisions; functions/src/admin/customBadges.test.cjs
// covers that path. The rules close every direct write that adds or changes
// a label, and keep removal and clearing open whatever the feature state.
describe("custom badges", () => {
  const update = (uid, patch) => updateDoc(doc(attendee(uid), `users/${uid}`), patch);
  /** Store a list on the account the way the server function would. */
  const storeCustomBadges = (uid, customBadges) =>
    testEnv.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), `users/${uid}`), { customBadges });
    });

  it("refuses a direct write that adds a label, with the feature on or off", async () => {
    await storeCustomBadges("approved-1", []);
    for (const enabled of [true, false]) {
      await setCustomBadgesFeature(enabled);
      await assertFails(update("approved-1", { customBadges: ["First Timers"] }));
    }
  });

  it("refuses a direct write that adds a label while the features document is missing", async () => {
    await storeCustomBadges("approved-1", []);
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().doc("config/features").delete();
    });
    await assertFails(update("approved-1", { customBadges: ["First Timers"] }));
  });

  it("refuses a direct write that changes or respells a stored label", async () => {
    await setCustomBadgesFeature(true);
    await storeCustomBadges("approved-1", ["Reader", "Writer"]);
    await assertFails(update("approved-1", { customBadges: ["Reader", "Admin"] }));
    await assertFails(update("approved-1", { customBadges: ["reader", "Writer"] }));
    await assertFails(update("approved-1", { customBadges: ["Reader", "Reader"] }));
    await assertFails(update("approved-1", { customBadges: "Reader" }));
  });

  it("refuses a stale direct write that would restore a label staff removed", async () => {
    await setCustomBadgesFeature(true);
    await storeCustomBadges("approved-1", ["Reader", "News Nerd"]);
    // Staff removal runs on the server and leaves only Reader stored.
    await storeCustomBadges("approved-1", ["Reader"]);
    await assertFails(update("approved-1", { customBadges: ["News Nerd"] }));
    await assertFails(update("approved-1", { customBadges: ["Reader", "News Nerd"] }));
  });

  it("allows removing, reordering and clearing stored labels with the feature on or off", async () => {
    for (const enabled of [true, false]) {
      await setCustomBadgesFeature(enabled);
      await storeCustomBadges("approved-1", ["Reader", "Writer", "Editor"]);
      await assertSucceeds(update("approved-1", { customBadges: ["Editor", "Reader"] }));
      await assertSucceeds(update("approved-1", { customBadges: ["Reader"] }));
      await assertSucceeds(update("approved-1", { customBadges: [] }));
      await storeCustomBadges("approved-1", ["Reader"]);
      await assertSucceeds(update("approved-1", { customBadges: null }));
    }
  });

  it("allows clearing while the features document is missing", async () => {
    await storeCustomBadges("approved-1", ["Reader"]);
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().doc("config/features").delete();
    });
    await assertSucceeds(update("approved-1", { customBadges: [] }));
  });

  it("keeps unrelated profile fields editable whatever the stored labels hold", async () => {
    await setCustomBadgesFeature(false);
    // A retained label that the current policy would refuse.
    await storeCustomBadges("approved-1", ["Admin"]);
    await assertSucceeds(update("approved-1", { bio: "An updated profile.", displayName: "Approved One" }));
    await assertSucceeds(update("approved-1", { bio: "Again.", customBadges: [] }));
    await storeCustomBadges("approved-1", ["Reader"]);
    await assertFails(update("approved-1", { bio: "With an addition.", customBadges: ["Reader", "Writer"] }));
  });

  it("refuses a write to another account's custom badges", async () => {
    await storeCustomBadges("approved-1", ["Reader"]);
    await assertFails(updateDoc(doc(attendee("pending-1"), "users/approved-1"), { customBadges: [] }));
  });

  it("refuses every client write to the removal decisions, the attendee's own included", async () => {
    await assertFails(setDoc(doc(nonAdmin(), "custom_badge_blocks/attendee-1"), { labels: [] }));
    await assertFails(setDoc(doc(nonAdmin(), "custom_badge_decisions/mine"), { uid: "attendee-1" }));
    await assertFails(getDoc(doc(nonAdmin(), "custom_badge_blocks/attendee-1")));
  });

  it("keeps badge reports private: no client writes one, and neither side reads it", async () => {
    const report = {
      targetUid: "attendee-1",
      label: "News Nerd",
      labelKey: "news nerd",
      reporterUid: "approved-1",
      createdAt: new Date(),
      status: "open",
    };
    let savedFeatures;
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      savedFeatures = (await getDoc(doc(ctx.firestore(), "config/features"))).data();
      await setDoc(doc(ctx.firestore(), "custom_badge_reports/cbr-private"), report);
    });
    await setCustomBadgesFeature(true);
    // The reporter cannot read or rewrite the report, nor file one directly.
    await assertFails(getDoc(doc(attendee("approved-1"), "custom_badge_reports/cbr-private")));
    await assertFails(setDoc(doc(attendee("approved-1"), "custom_badge_reports/cbr-new"), report));
    await assertFails(updateDoc(doc(attendee("approved-1"), "custom_badge_reports/cbr-private"), { status: "kept" }));
    // The reported attendee cannot read it either.
    await assertFails(getDoc(doc(attendee("attendee-1"), "custom_badge_reports/cbr-private")));
    await assertFails(getDocs(collection(attendee("attendee-1"), "custom_badge_reports")));
    await assertFails(getDoc(doc(anon(), "custom_badge_reports/cbr-private")));
    // Staff and operators read it, with every related flag off, and still
    // write only through the endpoints.
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "config/features"), {
        customBadges: false, attendeeDirectory: false, socialFeed: false, feedbackInbox: false,
      });
    });
    await assertSucceeds(getDoc(doc(staff(), "custom_badge_reports/cbr-private")));
    await assertSucceeds(getDocs(collection(admin(), "custom_badge_reports")));
    await assertFails(updateDoc(doc(staff(), "custom_badge_reports/cbr-private"), { status: "kept" }));
    await assertFails(setDoc(doc(admin(), "custom_badge_reports/cbr-new"), report));
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      if (savedFeatures) await setDoc(doc(ctx.firestore(), "config/features"), savedFeatures);
      else await deleteDoc(doc(ctx.firestore(), "config/features"));
      await deleteDoc(doc(ctx.firestore(), "custom_badge_reports/cbr-private"));
    });
  });

  it("keeps the badge report rate-limit window deny-all", async () => {
    await assertFails(getDoc(doc(attendee("approved-1"), "custom_badge_report_rate_limits/approved-1")));
    await assertFails(getDoc(doc(admin(), "custom_badge_report_rate_limits/approved-1")));
    await assertFails(setDoc(doc(attendee("approved-1"), "custom_badge_report_rate_limits/approved-1"), { requests: [] }));
  });
});

// Attendee export (issue 184). The file lives only in the response body, so
// the rules' part is the two stores around it: the account documents it is
// read from, and the audit row it writes. The rules file is unchanged; these
// pin the two facts the export relies on.
describe("attendee export: the source rows and the audit row (issue 184)", () => {
  beforeAll(async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "admin_logs/export-1"), {
        action: "exportAttendees",
        docPath: "users",
        uid: "staff-1",
        email: STAFF_EMAIL,
        at: new Date(),
        details: { rowCount: 3, filter: { status: "all", searched: false } },
      });
    });
  });

  it("a non-admin cannot list the account documents an export reads", async () => {
    await assertFails(getDocs(collection(nonAdmin(), "users")));
    await assertFails(getDocs(collection(attendee("approved-1"), "users")));
    await assertFails(getDocs(collection(anon(), "users")));
  });

  it("both admin tiers can list them: an export carries nothing the page does not already show", async () => {
    await assertSucceeds(getDocs(collection(staff(), "users")));
    await assertSucceeds(getDocs(collection(admin(), "users")));
  });

  it("no client of either tier can forge, change, or remove an export's audit row", async () => {
    for (const db of [admin(), staff(), nonAdmin()]) {
      await assertFails(
        setDoc(doc(db, "admin_logs/forged-export"), {
          action: "exportAttendees",
          docPath: "users",
          details: { rowCount: 0 },
        }),
      );
      await assertFails(
        updateDoc(doc(db, "admin_logs/export-1"), { details: { rowCount: 0 } }),
      );
      await assertFails(deleteDoc(doc(db, "admin_logs/export-1")));
    }
  });

  it("the audit row is the operator's to read, not staff's", async () => {
    await assertSucceeds(getDoc(doc(admin(), "admin_logs/export-1")));
    await assertFails(getDoc(doc(staff(), "admin_logs/export-1")));
    await assertFails(getDoc(doc(nonAdmin(), "admin_logs/export-1")));
  });
});

// Organizer-owned account fields (issue 185). `pastAttendance` is written by
// the updateAttendee endpoint alone. The rules deny it to every client by
// leaving it off the self-edit allowlist, and this block is the proof: each
// denied write has a control, the same write without the organizer field,
// that succeeds — so the denial is for that key and nothing else.
describe("organizer-owned account fields stay server-written (issue 185)", () => {
  const PROFILE = {
    email: "records@example.com",
    displayName: "Records One",
    pronouns: "",
    bio: "",
    organization: "",
    jobTitle: "",
    photoPath: null,
    socialHandles: {},
    badges: [],
    profileVisibility: "attendees_only",
    profileComplete: true,
    registrationStatus: "approved",
    approvalSource: "admin",
    speakerId: null,
    role: "attendee",
  };
  // One account with no list yet, and one that already holds a list.
  const FRESH = { uid: "records-fresh", ...PROFILE };
  const HELD = { uid: "records-held", ...PROFILE, pastAttendance: ["2024"] };

  beforeAll(async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, "users/records-fresh"), FRESH);
      await setDoc(doc(db, "users/records-held"), HELD);
      await setDoc(doc(db, "users_public/records-held"), {
        uid: "records-held",
        displayName: "Records One",
        badges: [],
        profileVisibility: "attendees_only",
        speakerId: null,
      });
      await setDoc(doc(db, "schedule_shares/records-held"), {
        sessionIds: ["session-1"],
        displayName: "Records One",
        scheduleVisibility: "private",
      });
    });
  });

  const fresh = () => doc(attendee("records-fresh"), "users/records-fresh");
  const held = () => doc(attendee("records-held"), "users/records-held");

  it("the owner cannot set pastAttendance alone", async () => {
    await assertFails(updateDoc(fresh(), { pastAttendance: ["2023"] }));
  });

  it("the owner cannot set it beside a field they own; the same edit without it succeeds", async () => {
    await assertFails(updateDoc(fresh(), { displayName: "Records Renamed", pastAttendance: ["2023"] }));
    await assertSucceeds(updateDoc(fresh(), { displayName: "Records Renamed" }));
  });

  it("the owner cannot set it through a setDoc that repeats every stored field; the same setDoc without it succeeds", async () => {
    const stored = { ...FRESH, displayName: "Records Renamed" };
    await assertFails(setDoc(fresh(), { ...stored, pastAttendance: ["2023"] }));
    await assertSucceeds(setDoc(fresh(), { ...stored, bio: "A new bio." }));
  });

  it("the owner cannot change or remove a stored list, by update, deleteField, or a setDoc that leaves it out", async () => {
    await assertFails(updateDoc(held(), { pastAttendance: ["2024", "2025"] }));
    await assertFails(updateDoc(held(), { pastAttendance: [] }));
    await assertFails(updateDoc(held(), { pastAttendance: deleteField() }));
    const { pastAttendance: _list, ...withoutList } = HELD;
    await assertFails(setDoc(held(), withoutList));
    // The control: repeating the stored list unchanged is not a write to it.
    await assertSucceeds(setDoc(held(), { ...HELD, bio: "Still here." }));
    await assertSucceeds(updateDoc(held(), { bio: "Here again." }));
  });

  it("another attendee and both admin tiers are denied the same writes from the browser", async () => {
    for (const db of [attendee("approved-1"), staff(), admin()]) {
      await assertFails(updateDoc(doc(db, "users/records-fresh"), { pastAttendance: ["2023"] }));
      await assertFails(updateDoc(doc(db, "users/records-held"), { pastAttendance: deleteField() }));
    }
  });

  it("no client of either tier can delete the account, its directory profile, or its schedule share", async () => {
    for (const db of [staff(), admin(), attendee("records-held")]) {
      await assertFails(deleteDoc(doc(db, "users/records-held")));
      await assertFails(deleteDoc(doc(db, "users_public/records-held")));
      await assertFails(deleteDoc(doc(db, "schedule_shares/records-held")));
    }
  });

  it("the owner can still read their own account document, list included", async () => {
    const snap = await assertSucceeds(getDoc(held()));
    if (!snap.data().pastAttendance) throw new Error("pastAttendance is on the owner's own account document");
  });
});

// The Unpublished changes page and the admin banner (issue #196) read the
// dirty drafts of every publishable collection and the publish runs straight
// from the browser. These are list queries, not the single-document reads
// the tier matrix above pins, so each shape the browser runs is pinned here
// (apps/web/src/admin/pendingChangesSource.js): both tiers may run it, and a
// signed-in non-admin and an anonymous client may not.
describe("unpublished changes reads (issue 196)", () => {
  // The failed read, as pendingChangesSource.js subscribeFailedPublishRuns
  // builds it (its web test pins the same clauses).
  const failedRuns = (db) =>
    query(
      collection(db, "cmsPublishQueue"),
      where("status", "==", "failed"),
      orderBy("requestedAt", "desc"),
      limit(20),
    );

  const shapes = [
    ...PUBLISHABLE.map((c) => [
      `${c}_drafts where status == dirty`,
      (db) => query(collection(db, `${c}_drafts`), where("status", "==", "dirty")),
    ]),
    [
      "cmsPublishQueue newest first, limit 10",
      (db) => query(collection(db, "cmsPublishQueue"), orderBy("requestedAt", "desc"), limit(10)),
    ],
    [
      "cmsPublishQueue where status == failed, newest first, limit 20",
      (db) => failedRuns(db),
    ],
  ];

  for (const [label, build] of shapes) {
    it(`${label}: an operator and a staff member may run it`, async () => {
      await assertSucceeds(getDocs(build(admin())));
      await assertSucceeds(getDocs(build(staff())));
    });

    it(`${label}: a signed-in non-admin and an anonymous client may not`, async () => {
      await assertFails(getDocs(build(nonAdmin())));
      await assertFails(getDocs(build(anon())));
    });
  }

  it("the failed read returns the 20 newest failed runs when more than 20 are failed", async () => {
    // Ids that sort OLDEST first, so a read that took the first 20 by id
    // would list the oldest runs and drop the newest.
    const ids = Array.from({ length: 25 }, (_, i) => `failed-run-${String(i).padStart(2, "0")}`);
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      for (const [i, id] of ids.entries()) {
        await setDoc(doc(db, `cmsPublishQueue/${id}`), {
          status: "failed",
          error: "stopped",
          request: { cmsContent: ["a"] },
          progress: {},
          requestedBy: ADMIN_EMAIL,
          requestedAt: new Date(Date.UTC(2026, 8, 1, 12, i)),
        });
      }
    });
    try {
      const snap = await getDocs(failedRuns(staff()));
      const listed = snap.docs.map((d) => d.id);
      const newest = ids.slice(5).reverse();
      if (JSON.stringify(listed) !== JSON.stringify(newest)) {
        throw new Error(`expected the 20 newest failed runs, got ${JSON.stringify(listed)}`);
      }
    } finally {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        for (const id of ids) await deleteDoc(doc(ctx.firestore(), `cmsPublishQueue/${id}`));
      });
    }
  });

  it("the dirty drafts query returns the seeded dirty draft to staff", async () => {
    const snap = await getDocs(
      query(collection(staff(), "cmsContent_drafts"), where("status", "==", "dirty")),
    );
    if (!snap.docs.some((d) => d.id === "pub")) {
      throw new Error("the dirty draft was not listed");
    }
  });
});

// The home page's History section (issue #194) reads cmsTimeline through the
// runtime listener, and the timeline editor lists both revisions. No rule
// changed for it: these pin that the listener's query and the editor's list
// reads are the reads the existing rules allow.
describe("cmsTimeline: the listener's query and the editor's list reads (issue 194)", () => {
  it("an anonymous reader may run the listener's visible-only query, and gets only visible entries", async () => {
    const snap = await assertSucceeds(
      getDocs(query(collection(anon(), "cmsTimeline"), where("visible", "==", true))),
    );
    const ids = snap.docs.map((d) => d.id);
    if (!ids.includes("pub")) throw new Error(`expected the visible entry, got ${ids.join(", ")}`);
    if (ids.includes("hidden")) throw new Error("a hidden entry reached an anonymous reader");
  });

  it("an anonymous reader may not list the collection without the visibility clause", async () => {
    await assertFails(getDocs(collection(anon(), "cmsTimeline")));
  });

  it("either admin tier may list both revisions, as the editor does", async () => {
    for (const db of [staff(), admin()]) {
      await assertSucceeds(getDocs(collection(db, "cmsTimeline")));
      await assertSucceeds(getDocs(collection(db, "cmsTimeline_drafts")));
    }
  });

  it("a signed-in non-admin may not list the drafts, nor write either revision", async () => {
    await assertFails(getDocs(collection(nonAdmin(), "cmsTimeline_drafts")));
    await assertFails(getDocs(collection(anon(), "cmsTimeline_drafts")));
    for (const db of [nonAdmin(), staff(), admin()]) {
      await assertFails(setDoc(doc(db, "cmsTimeline/new-entry"), { year: 2024, title: "x", visible: true }));
      await assertFails(setDoc(doc(db, "cmsTimeline_drafts/new-entry"), { year: 2024, title: "x" }));
    }
  });
});

// Event data export (issue 329). Spreadsheets and the package live only in
// the response body. The rules' part is the stores around them: the order
// and admission collections no client of any tier may read (so the operator
// endpoint is the only way to list them), the speaker and pitch collections
// both admin tiers already read (so a staff spreadsheet adds no reach), the
// collections a package leaves out, and the audit rows no client can forge.
describe("event data export: sources and audit rows (issue 329)", () => {
  beforeAll(async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, "ticket_orders/export-order"), { purchaserEmail: "buyer@example.com", totalAmount: 5000 });
      await setDoc(doc(db, "tickets/export-ticket"), { orderId: "export-order", email: "holder@example.com" });
      await setDoc(doc(db, "speakers/export-speaker"), { firstName: "Ada", email: "ada@example.com" });
      await setDoc(doc(db, "session_pitches/export-pitch"), { title: "Pitch", privateNotes: "note" });
      await setDoc(doc(db, "admin_logs/export-package-1"), {
        action: "downloadEventPackage",
        docPath: "event-package",
        uid: "admin-1",
        email: ADMIN_EMAIL,
        at: new Date(),
        details: { sections: ["program"], includeStaffNotes: false },
      });
    });
  });

  it("no client of any tier reads orders or admissions: only the operator endpoint lists them", async () => {
    for (const db of [admin(), staff(), nonAdmin(), anon()]) {
      await assertFails(getDocs(collection(db, "ticket_orders")));
      await assertFails(getDoc(doc(db, "ticket_orders/export-order")));
      await assertFails(getDocs(collection(db, "tickets")));
    }
  });

  it("both admin tiers already read speakers and pitches, which the staff exports draw on; nobody else does", async () => {
    for (const db of [admin(), staff()]) {
      await assertSucceeds(getDocs(collection(db, "speakers")));
      await assertSucceeds(getDocs(collection(db, "session_pitches")));
    }
    for (const db of [nonAdmin(), anon()]) {
      await assertFails(getDocs(collection(db, "speakers")));
      await assertFails(getDocs(collection(db, "session_pitches")));
    }
  });

  it("config/bootstrap, which a package never carries, stays unreadable to every client", async () => {
    for (const db of [admin(), staff(), nonAdmin(), anon()]) {
      await assertFails(getDoc(doc(db, "config/bootstrap")));
    }
  });

  it("no client can forge, change, or remove an export's audit row, and staff cannot read it", async () => {
    for (const db of [admin(), staff(), nonAdmin()]) {
      for (const action of ["exportEventData", "downloadEventPackage"]) {
        await assertFails(setDoc(doc(db, `admin_logs/forged-${action}`), { action, docPath: "event-package" }));
      }
      await assertFails(updateDoc(doc(db, "admin_logs/export-package-1"), { details: {} }));
      await assertFails(deleteDoc(doc(db, "admin_logs/export-package-1")));
    }
    await assertSucceeds(getDoc(doc(admin(), "admin_logs/export-package-1")));
    await assertFails(getDoc(doc(staff(), "admin_logs/export-package-1")));
  });
});

// Reply notifications are a private, server-owned account subtree (issue
// #542). The owner needs the same live account grant and two feature flags as
// the feed. Staff have no cleanup exception here because the item belongs to
// one recipient.
describe("private reply notification reads (issue 542)", () => {
  const notification = (db, uid, replyId = "reply-1") => (
    doc(db, `users/${uid}/notifications/${replyId}`)
  );
  const notificationList = (db, uid) => collection(db, `users/${uid}/notifications`);

  async function setFeatures(data) {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const ref = doc(ctx.firestore(), "config/features");
      if (data === null) await deleteDoc(ref);
      else await setDoc(ref, data);
    });
  }

  beforeAll(async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      for (const [uid, account] of [
        ["pending-notification", { registrationStatus: "pending", speakerId: null }],
        ["revoked-notification", { registrationStatus: "revoked", speakerId: null }],
        ["deleted-notification", { registrationStatus: "approved", speakerId: null }],
      ]) {
        await setDoc(doc(db, `users/${uid}`), { uid, ...account });
      }
      await setDoc(doc(db, "users_public/public-notification"), {
        uid: "public-notification",
        displayName: "Public only",
        profileVisibility: "public",
      });
      for (const uid of [
        "approved-1",
        "speaker-1",
        "pending-notification",
        "revoked-notification",
        "deleted-notification",
        "public-notification",
      ]) {
        await setDoc(notification(db, uid), {
          kind: "post_reply",
          rootPostId: "root-1",
          replyPostId: "reply-1",
          createdAt: new Date("2026-11-01T12:00:00.000Z"),
          readAt: null,
        });
      }
      await deleteDoc(doc(db, "users/deleted-notification"));
    });
  });

  afterAll(async () => {
    await setFeatures({ attendeeDirectory: true, publicAttendeeProfiles: false });
  });

  it("allows an approved attendee and a speaker to get and list only their own notifications", async () => {
    await setFeatures({ socialFeed: true, attendeeDirectory: true });
    for (const uid of ["approved-1", "speaker-1"]) {
      const owner = attendee(uid);
      await assertSucceeds(getDoc(notification(owner, uid)));
      await assertSucceeds(getDocs(notificationList(owner, uid)));
    }
  });

  it("requires both feed flags for owner get and list", async () => {
    for (const data of [
      null,
      {},
      { socialFeed: true },
      { attendeeDirectory: true },
      { socialFeed: "true", attendeeDirectory: true },
      { socialFeed: true, attendeeDirectory: false },
    ]) {
      await setFeatures(data);
      const owner = attendee("approved-1");
      await assertFails(getDoc(notification(owner, "approved-1")));
      await assertFails(getDocs(notificationList(owner, "approved-1")));
    }
  });

  it("refuses pending, revoked, deleted and public-only accounts", async () => {
    await setFeatures({ socialFeed: true, attendeeDirectory: true });
    for (const uid of [
      "pending-notification",
      "revoked-notification",
      "deleted-notification",
      "public-notification",
    ]) {
      const owner = attendee(uid);
      await assertFails(getDoc(notification(owner, uid)));
      await assertFails(getDocs(notificationList(owner, uid)));
    }
  });

  it("refuses another attendee, non-owner staff and anonymous readers", async () => {
    await setFeatures({ socialFeed: true, attendeeDirectory: true });
    for (const reader of [attendee("approved-1"), staff(), admin(), anon()]) {
      await assertFails(getDoc(notification(reader, "speaker-1")));
      await assertFails(getDocs(notificationList(reader, "speaker-1")));
    }
  });

  it("denies every client create, update and delete", async () => {
    await setFeatures({ socialFeed: true, attendeeDirectory: true });
    for (const writer of [attendee("approved-1"), staff(), admin()]) {
      await assertFails(setDoc(notification(writer, "approved-1", "forged"), {
        kind: "post_reply",
        rootPostId: "root-1",
        replyPostId: "forged",
        createdAt: serverTimestamp(),
        readAt: null,
      }));
      await assertFails(updateDoc(notification(writer, "approved-1"), { readAt: serverTimestamp() }));
      await assertFails(deleteDoc(notification(writer, "approved-1")));
    }
  });
});

// The private attendee feed (issue #506). Attendees read posts only with
// BOTH socialFeed and attendeeDirectory true and a current account grant
// (approved, or linked to a speaker). Staff and operators read posts and
// reports with either flag off: the cleanup exception. Reports are
// staff-only, and no client writes either store. The handler side is in
// tests/social-feed.rules.test.js.
describe("the attendee feed and its reports (issue 506)", () => {
  const FEATURE_STATES = [
    { name: "no features document", data: null, open: false },
    { name: "neither flag", data: {}, open: false },
    { name: "the directory only", data: { attendeeDirectory: true }, open: false },
    { name: "the feed only", data: { socialFeed: true, attendeeDirectory: false }, open: false },
    { name: "a string flag", data: { socialFeed: "true", attendeeDirectory: true }, open: false },
    { name: "both flags", data: { socialFeed: true, attendeeDirectory: true }, open: true },
  ];

  async function setFeatures(data) {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const ref = doc(ctx.firestore(), "config/features");
      if (data === null) await deleteDoc(ref);
      else await setDoc(ref, data);
    });
  }

  beforeAll(async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      for (const [uid, registrationStatus] of [["ticketed-sf", "ticketed"], ["revoked-sf", "revoked"]]) {
        await setDoc(doc(db, `users/${uid}`), { uid, email: `${uid}@example.com`, registrationStatus, speakerId: null, role: "attendee" });
      }
      const created = new Date("2026-11-01T12:00:00.000Z");
      await setDoc(doc(db, "social_posts/sf-root"), { state: "active", authorUid: "speaker-1", text: "Root.", createdAt: created, parentPostId: null });
      await setDoc(doc(db, "social_posts/sf-reply"), { state: "active", authorUid: "approved-1", text: "Reply.", createdAt: created, parentPostId: "sf-root" });
      await setDoc(doc(db, "social_posts/sf-gone"), { state: "removed", parentPostId: null, createdAt: created, removedAt: created });
      await setDoc(doc(db, "social_reports/sf-report"), { postId: "sf-root", reporterUid: "approved-1", createdAt: created });
    });
  });

  afterAll(async () => {
    await setFeatures({ attendeeDirectory: true, publicAttendeeProfiles: false });
  });

  for (const { name, data, open } of FEATURE_STATES) {
    it(`posts with ${name}: approved attendees and speakers ${open ? "read" : "are refused"}; staff and operators always read`, async () => {
      await setFeatures(data);
      for (const reader of [attendee("approved-1"), attendee("speaker-1")]) {
        const read = getDoc(doc(reader, "social_posts/sf-root"));
        const list = getDocs(collection(reader, "social_posts"));
        if (open) {
          await assertSucceeds(read);
          await assertSucceeds(list);
        } else {
          await assertFails(read);
          await assertFails(list);
        }
      }
      for (const reader of [staff(), admin()]) {
        await assertSucceeds(getDoc(doc(reader, "social_posts/sf-root")));
        await assertSucceeds(getDocs(collection(reader, "social_posts")));
      }
    });

    it(`posts with ${name}: pending, ticketed, revoked, account-less and anonymous readers are refused`, async () => {
      await setFeatures(data);
      // "sf-no-account" has no users document. nonAdmin() is not used here:
      // an earlier suite seeds users/attendee-1 as approved.
      for (const reader of [attendee("pending-1"), attendee("ticketed-sf"), attendee("revoked-sf"), attendee("sf-no-account"), anon()]) {
        await assertFails(getDoc(doc(reader, "social_posts/sf-root")));
        await assertFails(getDocs(collection(reader, "social_posts")));
      }
    });
  }

  it("a public profile grants no feed access: an anonymous visitor is refused with public profiles on", async () => {
    await setFeatures({ socialFeed: true, attendeeDirectory: true, publicAttendeeProfiles: true });
    await assertSucceeds(getDoc(doc(anon(), "users_public/public-profile")));
    await assertFails(getDoc(doc(anon(), "social_posts/sf-root")));
    await assertFails(getDocs(collection(anon(), "social_posts")));
  });

  it("an expired staff grant still on the list reads neither posts nor reports", async () => {
    await setFeatures({});
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "config/bootstrap"), {
        adminEmails: [ADMIN_EMAIL],
        staffEmails: [STAFF_EMAIL],
        staffExpiry: { [STAFF_EMAIL]: new Date(Date.now() - 60 * 60 * 1000) },
      });
    });
    try {
      await assertFails(getDoc(doc(staff(), "social_posts/sf-root")));
      await assertFails(getDoc(doc(staff(), "social_reports/sf-report")));
    } finally {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), "config/bootstrap"), { adminEmails: [ADMIN_EMAIL], staffEmails: [STAFF_EMAIL] });
      });
    }
  });

  it("the active-root query returns roots only: no replies, no tombstones", async () => {
    await setFeatures({ socialFeed: true, attendeeDirectory: true });
    const roots = await assertSucceeds(getDocs(query(
      collection(attendee("approved-1"), "social_posts"),
      where("state", "==", "active"),
      where("parentPostId", "==", null),
    )));
    const ids = roots.docs.map((d) => d.id);
    expect(ids).toContain("sf-root");
    expect(ids).not.toContain("sf-reply");
    expect(ids).not.toContain("sf-gone");
    expect(roots.docs.every((d) => d.data().state === "active" && d.data().parentPostId === null)).toBe(true);
  });

  it("reports: staff and operators read and list them with the flags off; the reporter, the author and everyone else cannot, flags on", async () => {
    await setFeatures({});
    for (const reader of [staff(), admin()]) {
      await assertSucceeds(getDoc(doc(reader, "social_reports/sf-report")));
      await assertSucceeds(getDocs(collection(reader, "social_reports")));
    }
    await setFeatures({ socialFeed: true, attendeeDirectory: true });
    // approved-1 sent the report; speaker-1 wrote the post.
    for (const reader of [attendee("approved-1"), attendee("speaker-1"), attendee("pending-1"), nonAdmin(), anon()]) {
      await assertFails(getDoc(doc(reader, "social_reports/sf-report")));
      await assertFails(getDocs(collection(reader, "social_reports")));
      await assertFails(getDocs(query(collection(reader, "social_reports"), where("reporterUid", "==", "approved-1"))));
    }
  });

  it("no client writes a post or a report, admin of either tier included", async () => {
    await setFeatures({ socialFeed: true, attendeeDirectory: true });
    const forgedPost = { state: "active", authorUid: "approved-1", text: "Forged.", createdAt: new Date(), parentPostId: null };
    const forgedReport = { postId: "sf-root", reporterUid: "approved-1", createdAt: new Date() };
    for (const writer of [admin(), staff(), attendee("approved-1"), attendee("speaker-1"), attendee("pending-1"), attendee("ticketed-sf"), attendee("revoked-sf"), attendee("sf-no-account"), anon()]) {
      await assertFails(setDoc(doc(writer, "social_posts/forged"), forgedPost));
      await assertFails(setDoc(doc(writer, "social_posts/forged-reply"), { ...forgedPost, parentPostId: "sf-root" }));
      await assertFails(updateDoc(doc(writer, "social_posts/sf-root"), { state: "removed" }));
      await assertFails(deleteDoc(doc(writer, "social_posts/sf-root")));
      await assertFails(updateDoc(doc(writer, "social_posts/sf-reply"), { text: "Forged reply." }));
      await assertFails(deleteDoc(doc(writer, "social_posts/sf-reply")));
      await assertFails(setDoc(doc(writer, "social_reports/forged"), forgedReport));
      await assertFails(deleteDoc(doc(writer, "social_reports/sf-report")));
    }
  });
});
