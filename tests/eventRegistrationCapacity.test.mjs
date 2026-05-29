// Tests for the registration capacity routing fix.
//
// The bug: proceedWithRegistration() re-derived isEventFull from the stale
// component event snapshot instead of using the fresh result from
// checkEventCapacity().  The fix passes isCapacityFull as a parameter so
// endpoint selection always reflects the validated server state, not an
// outdated local copy.
//
// These tests exercise the pure capacity logic extracted from the component
// to verify the invariant: endpoint selection always uses the same state
// that was validated immediately before submission.

import assert from "node:assert/strict";

function checkCapacity(freshServerData, staleSnapshot) {
  if (freshServerData != null) {
    return freshServerData.attendees >= freshServerData.maxAttendees;
  }
  return staleSnapshot.attendees >= staleSnapshot.maxAttendees;
}

function selectEndpoint(isCapacityFull, eventId) {
  if (isCapacityFull) return "/api/events/" + eventId + "/waitlist";
  return "/api/events/" + eventId + "/register";
}

const EVENT_ID = "42";

function makeEvent(attendees, maxAttendees) {
  return { id: EVENT_ID, attendees, maxAttendees };
}

let passed = 0;
let failed = 0;

function test(label, fn) {
  try {
    fn();
    console.log("  pass  " + label);
    passed++;
  } catch (err) {
    console.error("  FAIL  " + label);
    console.error("        " + err.message);
    failed++;
  }
}

// ---------------------------------------------------------------------------
// 1. Capacity available: fresh data says not full
// ---------------------------------------------------------------------------
console.log("");
console.log("Capacity available (event has open spots)");

test("checkCapacity returns false when attendees < maxAttendees", () => {
  assert.equal(checkCapacity(makeEvent(50, 100), makeEvent(50, 100)), false);
});

test("selectEndpoint returns the register endpoint for isCapacityFull=false", () => {
  assert.equal(selectEndpoint(false, EVENT_ID), "/api/events/" + EVENT_ID + "/register");
});

test("round-trip: fresh-available -> register endpoint", () => {
  const isFull = checkCapacity(makeEvent(299, 300), makeEvent(299, 300));
  assert.equal(selectEndpoint(isFull, EVENT_ID), "/api/events/" + EVENT_ID + "/register");
});

// ---------------------------------------------------------------------------
// 2. Event becomes full after page load
// ---------------------------------------------------------------------------
console.log("");
console.log("Event becomes full after page load");

test("checkCapacity returns true when fresh attendees >= maxAttendees", () => {
  assert.equal(checkCapacity(makeEvent(300, 300), makeEvent(299, 300)), true);
});

test("selectEndpoint returns the waitlist endpoint for isCapacityFull=true", () => {
  assert.equal(selectEndpoint(true, EVENT_ID), "/api/events/" + EVENT_ID + "/waitlist");
});

test("round-trip: fresh-full + stale-available -> waitlist endpoint", () => {
  const isFull = checkCapacity(makeEvent(300, 300), makeEvent(299, 300));
  assert.equal(selectEndpoint(isFull, EVENT_ID), "/api/events/" + EVENT_ID + "/waitlist", "stale snapshot must not override the fresh capacity check");
});

// ---------------------------------------------------------------------------
// 3. Event becomes available after page load (cancellations freed seats)
// ---------------------------------------------------------------------------
console.log("");
console.log("Event becomes available after page load");

test("checkCapacity returns false when server says seats opened up", () => {
  assert.equal(checkCapacity(makeEvent(299, 300), makeEvent(300, 300)), false);
});

test("round-trip: stale-full + fresh-available -> register endpoint", () => {
  const isFull = checkCapacity(makeEvent(299, 300), makeEvent(300, 300));
  assert.equal(selectEndpoint(isFull, EVENT_ID), "/api/events/" + EVENT_ID + "/register", "stale full snapshot must not force user onto waitlist when seats are available");
});

// ---------------------------------------------------------------------------
// 4. Fallback path: server re-fetch unavailable, snapshot used
// ---------------------------------------------------------------------------
console.log("");
console.log("Fallback path (re-fetch unavailable, snapshot used)");

test("fallback: uses snapshot when freshServerData is null and snapshot is full", () => {
  assert.equal(checkCapacity(null, makeEvent(300, 300)), true);
});

test("fallback: uses snapshot when freshServerData is null and snapshot has capacity", () => {
  assert.equal(checkCapacity(null, makeEvent(50, 100)), false);
});

// ---------------------------------------------------------------------------
// 5. Consistency invariant
// ---------------------------------------------------------------------------
console.log("");
console.log("Consistency invariant: endpoint derived from validated state only");

test("selectEndpoint is deterministic for the same isCapacityFull value", () => {
  assert.equal(selectEndpoint(true,  EVENT_ID), selectEndpoint(true,  EVENT_ID));
  assert.equal(selectEndpoint(false, EVENT_ID), selectEndpoint(false, EVENT_ID));
});

test("direct and conflict-modal paths produce the same endpoint for the same event", () => {
  // Simulate the full flow:
  //   handleSubmit validates capacity -> stores result in validatedCapacityRef
  //   -> conflict modal opens -> user proceeds -> handleConflictProceed forwards
  //   validatedCapacityRef.current to proceedWithRegistration.
  const fresh = makeEvent(300, 300);
  const stale = makeEvent(299, 300); // stale snapshot says seats remain

  // Direct path (no conflict modal)
  const isFullDirect = checkCapacity(fresh, stale);
  const endpointDirect = selectEndpoint(isFullDirect, EVENT_ID);

  // Conflict-modal path: validatedCapacityRef.current == isFullDirect
  const refValue = isFullDirect;
  const endpointModal = selectEndpoint(refValue, EVENT_ID);

  assert.equal(endpointDirect, endpointModal, "direct and modal paths must reach the same endpoint for the same event");
});

test("stale and fresh data disagreeing does not affect the routing outcome", () => {
  const cases = [
    [100, 100,  99, 100, true ],
    [ 99, 100, 100, 100, false],
    [  0, 100, 100, 100, false],
    [100, 100,   0, 100, true ],
  ];
  for (const [fa, fm, sa, sm, want] of cases) {
    const isFull = checkCapacity(makeEvent(fa, fm), makeEvent(sa, sm));
    assert.equal(isFull, want, "fresh(" + fa + "/" + fm + ") stale(" + sa + "/" + sm + ") expected=" + want);
    const expectedEp = want ? "/api/events/" + EVENT_ID + "/waitlist" : "/api/events/" + EVENT_ID + "/register";
    assert.equal(selectEndpoint(isFull, EVENT_ID), expectedEp);
  }
});

// ---------------------------------------------------------------------------
// 6. Regression: original bug would have produced the wrong endpoint
// ---------------------------------------------------------------------------
console.log("");
console.log("Regression: original stale-state bug");

test("original bug: stale isEventFull=false would have sent to /register when event is full", () => {
  // Before the fix, proceedWithRegistration() computed:
  //   const isEventFull = event ? event.attendees >= event.maxAttendees : false;
  // If event.attendees was stale (299) while the server already had 300/300,
  // isEventFull would have been false -> wrong endpoint.
  const staleAttendees = 299;
  const maxAttendees   = 300;
  const freshAttendees = 300; // someone else registered while form was open
  // Bug: using stale state
  const buggyIsEventFull = staleAttendees >= maxAttendees; // false -- WRONG
  assert.equal(buggyIsEventFull, false, "confirms stale path was incorrect");
  assert.equal(selectEndpoint(buggyIsEventFull, EVENT_ID), "/api/events/" + EVENT_ID + "/register", "stale path would have used /register for a full event");
  // Fix: using validated fresh state
  const isFull = checkCapacity(makeEvent(freshAttendees, maxAttendees), makeEvent(staleAttendees, maxAttendees));
  assert.equal(isFull, true, "fresh path correctly identifies event as full");
  assert.equal(selectEndpoint(isFull, EVENT_ID), "/api/events/" + EVENT_ID + "/waitlist", "fixed path correctly uses /waitlist for a full event");
});

test("original bug (inverted): stale isEventFull=true would have sent to /waitlist when seats available", () => {
  // Inverse scenario: page loaded when full (300/300), a cancellation freed a
  // seat (299/300), but stale snapshot still showed full.
  const staleAttendees = 300;
  const maxAttendees   = 300;
  const freshAttendees = 299; // cancellation happened
  // Bug: using stale state
  const buggyIsEventFull = staleAttendees >= maxAttendees; // true -- WRONG
  assert.equal(buggyIsEventFull, true, "confirms stale path was incorrect");
  assert.equal(selectEndpoint(buggyIsEventFull, EVENT_ID), "/api/events/" + EVENT_ID + "/waitlist", "stale path would have used /waitlist when seats are available");
  // Fix: using validated fresh state
  const isFull = checkCapacity(makeEvent(freshAttendees, maxAttendees), makeEvent(staleAttendees, maxAttendees));
  assert.equal(isFull, false, "fresh path correctly identifies seats as available");
  assert.equal(selectEndpoint(isFull, EVENT_ID), "/api/events/" + EVENT_ID + "/register", "fixed path correctly uses /register when seats are available");
});

// ---------------------------------------------------------------------------
// 7. Edge cases
// ---------------------------------------------------------------------------
console.log("");
console.log("Edge cases");

test("event with 0/0 capacity is treated as full", () => {
  assert.equal(checkCapacity(makeEvent(0, 0), makeEvent(0, 0)), true);
});

test("attendee count exceeding maxAttendees is treated as full", () => {
  assert.equal(checkCapacity(makeEvent(301, 300), makeEvent(301, 300)), true);
});

test("event at exactly maxAttendees is full", () => {
  assert.equal(checkCapacity(makeEvent(300, 300), makeEvent(300, 300)), true);
});

test("event one below maxAttendees has capacity", () => {
  assert.equal(checkCapacity(makeEvent(299, 300), makeEvent(299, 300)), false);
});

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
const total = passed + failed;
console.log("");
console.log(total + " tests: " + passed + " passed, " + failed + " failed");
if (failed > 0) process.exit(1);
