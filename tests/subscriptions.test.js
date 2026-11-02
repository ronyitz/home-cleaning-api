// Tests for push subscriptions:
// - notifySubscription: called directly (no app, no HTTP), webpush.sendNotification is replaced,
//   so nothing is sent to a real push service.
// - /api/push routes: real HTTP requests through the app with supertest.
process.env.RATE_LIMIT_ENABLED = "false";
process.env.JWT_SECRET = "test-secret";
process.env.VAPID_PUBLIC_KEY = "test-vapid-public-key";

// Replace the notification queue, so loading the app doesn't connect to Redis.
jest.mock("../src/queues/notificationQueue", () => ({
  notificationQueue: { add: jest.fn() },
}));

const request = require("supertest");
const jwt = require("jsonwebtoken");
const app = require("../src/app");
const webpush = require("web-push");
const { UnrecoverableError } = require("bullmq");
const { notifySubscription } = require("../src/services/subscriptionService");
const Subscription = require("../src/models/Subscription");

const mongoose = require("mongoose");
// A standalone server is enough: nothing here runs a transaction
// (no signup - tokens are signed directly below).
const { MongoMemoryServer } = require("mongodb-memory-server");

let mongoServer;

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
}, 60000);

afterEach(async () => {
  jest.restoreAllMocks();
  const collections = mongoose.connection.collections;
  for (const name in collections) {
    await collections[name].deleteMany({});
  }
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
});

// Saves a subscription for a random user and household.
// Returns the saved document.
async function createSubscription() {
  return Subscription.create({
    user: new mongoose.Types.ObjectId(),
    household: new mongoose.Types.ObjectId(),
    endpoint: "https://fcm.googleapis.com/fcm/send/test-device",
    keys: { p256dh: "test-p256dh", auth: "test-auth" },
  });
}

const USER_ID = "64a000000000000000000001";
const OTHER_USER_ID = "64a000000000000000000002";
const HOUSEHOLD_ID = "64b000000000000000000001";
const OTHER_HOUSEHOLD_ID = "64b000000000000000000002";

// authenticate only checks the signature, so a signed token is enough - no user in the DB needed.
function tokenFor(userId, householdId = HOUSEHOLD_ID) {
  return jwt.sign({ userId, householdId }, process.env.JWT_SECRET);
}

// Builds an error shaped like the ones webpush.sendNotification rejects with.
function pushError(statusCode) {
  return Object.assign(new Error(`Push failed with ${statusCode}`), { statusCode });
}

describe("notifySubscription", () => {
  it("sends the title and body to the subscription's endpoint", async () => {
    const subcription = await createSubscription();
    const send = jest.spyOn(webpush, "sendNotification").mockResolvedValue({ statusCode: 201 });
    await notifySubscription(subcription._id, { title: "aaa", body: "bbb" });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].endpoint).toBe(subcription.endpoint);
    const payload = JSON.parse(send.mock.calls[0][1]);
    expect(payload.title).toBe("aaa");
    expect(payload.body).toBe("bbb");
  });

  it("does not send when the subscription no longer exists", async () => {
    const missingId = new mongoose.Types.ObjectId();
    const send = jest.spyOn(webpush, "sendNotification").mockResolvedValue({ statusCode: 201 });
    await notifySubscription(missingId, { title: "title", body: "body" });
    expect(send).not.toHaveBeenCalled();
  });

  it("deletes the subscription when the push service answers 410", async () => {
    const subcription = await createSubscription();
    const subcriptionAfterSending1 = await Subscription.findById(subcription._id);
    expect(subcriptionAfterSending1).not.toBe(null);
    jest.spyOn(webpush, "sendNotification").mockRejectedValueOnce(pushError(410));
    await notifySubscription(subcription._id, { title: "title", body: "body" });
    const subcriptionAfterSending2 = await Subscription.findById(subcription._id);
    expect(subcriptionAfterSending2).toBe(null);
  });


  it("throws and keeps the subscription when the push service answers 503", async () => {
    const subcription = await createSubscription();
    jest.spyOn(webpush, "sendNotification").mockRejectedValueOnce(pushError(503));
    await expect(notifySubscription(subcription._id, { title: "title", body: "body" })).rejects.toMatchObject({ statusCode: 503 });
    const subcriptionAfterSending = await Subscription.findById(subcription._id);
    expect(subcriptionAfterSending).not.toBe(null);
  });

  it("throws when the request fails without a status code (network error)", async () => {
    const subcription = await createSubscription();
    const networkError = new Error("network down");
    jest.spyOn(webpush, "sendNotification").mockRejectedValueOnce(networkError);
    await expect(notifySubscription(subcription._id, { title: "title", body: "body" })).rejects.toBe(networkError);
    const subcriptionAfterSending = await Subscription.findById(subcription._id);
    expect(subcriptionAfterSending).not.toBe(null);
  });

  it("throws UnrecoverableError and keeps the subscription when the push service answers 403", async () => {
    const subscription = await createSubscription();
    jest.spyOn(webpush, "sendNotification").mockRejectedValueOnce(pushError(403));
    await expect(notifySubscription(subscription._id, { title: "title", body: "body" })).rejects.toBeInstanceOf(UnrecoverableError);
    const subscriptionAfterSending = await Subscription.findById(subscription._id);
    expect(subscriptionAfterSending).not.toBe(null);
  });
});

// What a browser sends after PushManager.subscribe().
const ENDPOINT = "https://fcm.googleapis.com/fcm/send/test-device";
const validBody = { endpoint: ENDPOINT, keys: { p256dh: "test-p256dh", auth: "test-auth" } };

describe("GET /api/push/vapid-public-key", () => {
  it("returns 401 without a token", async () => {
    const response = await request(app).get("/api/push/vapid-public-key");

    expect(response.status).toBe(401);
  });

  it("returns the VAPID public key", async () => {
    const response = await request(app)
      .get("/api/push/vapid-public-key")
      .set("Authorization", `Bearer ${tokenFor(USER_ID)}`);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ publicKey: "test-vapid-public-key" });
  });
});

describe("POST /api/push/subscribe", () => {
  it("returns 401 and saves nothing without a token", async () => {
    const response = await request(app)
      .post("/api/push/subscribe")
      .send(validBody);

    expect(response.status).toBe(401);
    expect(response.body.error.message).toBe("No token provided");
    expect(await Subscription.countDocuments()).toBe(0);
  });

  it.each([
    ["endpoint is missing", { keys: validBody.keys }],
    ["endpoint is not https", { ...validBody, endpoint: "http://fcm.googleapis.com/fcm/send/test-device" }],
    ["keys is missing", { endpoint: ENDPOINT }],
    ["keys.auth is empty", { endpoint: ENDPOINT, keys: { p256dh: "test-p256dh", auth: "  " } }],
  ])("returns 422 and saves nothing when %s", async (_, body) => {
    const response = await request(app)
      .post("/api/push/subscribe")
      .set("Authorization", `Bearer ${tokenFor(USER_ID)}`)
      .send(body);

    expect(response.status).toBe(422);
    expect(await Subscription.countDocuments()).toBe(0);
  });

  it("saves the subscription with the user and household from the token, not from the body", async () => {
    const response = await request(app)
      .post("/api/push/subscribe")
      .set("Authorization", `Bearer ${tokenFor(USER_ID)}`)
      .send({ ...validBody, user: OTHER_USER_ID });

    expect(response.status).toBe(200);
    const saved = await Subscription.findOne({ endpoint: ENDPOINT });
    expect(saved.user.toString()).toBe(USER_ID);
    expect(saved.household.toString()).toBe(HOUSEHOLD_ID);
    expect(saved.keys.p256dh).toBe("test-p256dh");
    expect(saved.keys.auth).toBe("test-auth");
  });

  it("keeps one document per endpoint and updates its keys when subscribing again", async () => {
    const token = tokenFor(USER_ID);
    await request(app).post("/api/push/subscribe").set("Authorization", `Bearer ${token}`).send(validBody);

    const response = await request(app)
      .post("/api/push/subscribe")
      .set("Authorization", `Bearer ${token}`)
      .send({ endpoint: ENDPOINT, keys: { p256dh: "new-p256dh", auth: "new-auth" } });

    expect(response.status).toBe(200);
    expect(await Subscription.countDocuments()).toBe(1);
    const saved = await Subscription.findOne({ endpoint: ENDPOINT });
    expect(saved.keys.p256dh).toBe("new-p256dh");
    expect(saved.keys.auth).toBe("new-auth");
  });

  // A browser has one endpoint. When another user logs in on the same browser and subscribes,
  // the browser should get that user's notifications from now on, not the previous user's.
  it("moves an existing endpoint to the user who subscribes with it now", async () => {
    await request(app).post("/api/push/subscribe").set("Authorization", `Bearer ${tokenFor(USER_ID)}`).send(validBody);

    const response = await request(app)
      .post("/api/push/subscribe")
      .set("Authorization", `Bearer ${tokenFor(OTHER_USER_ID, OTHER_HOUSEHOLD_ID)}`)
      .send(validBody);

    expect(response.status).toBe(200);
    expect(await Subscription.countDocuments()).toBe(1);
    const saved = await Subscription.findOne({ endpoint: ENDPOINT });
    expect(saved.user.toString()).toBe(OTHER_USER_ID);
    expect(saved.household.toString()).toBe(OTHER_HOUSEHOLD_ID);
  });
});

describe("POST /api/push/unsubscribe", () => {
  // Saves a subscription owned by userId.
  function subscribeAs(userId) {
    return Subscription.create({ ...validBody, user: userId, household: HOUSEHOLD_ID });
  }

  it("returns 401 and deletes nothing without a token", async () => {
    await subscribeAs(USER_ID);

    const response = await request(app)
      .post("/api/push/unsubscribe")
      .send({ endpoint: ENDPOINT });

    expect(response.status).toBe(401);
    expect(await Subscription.countDocuments()).toBe(1);
  });

  it("returns 422 when endpoint is not https", async () => {
    const response = await request(app)
      .post("/api/push/unsubscribe")
      .set("Authorization", `Bearer ${tokenFor(USER_ID)}`)
      .send({ endpoint: "not-a-url" });

    expect(response.status).toBe(422);
  });

  it("deletes my subscription", async () => {
    await subscribeAs(USER_ID);

    const response = await request(app)
      .post("/api/push/unsubscribe")
      .set("Authorization", `Bearer ${tokenFor(USER_ID)}`)
      .send({ endpoint: ENDPOINT });

    expect(response.status).toBe(200);
    expect(await Subscription.countDocuments()).toBe(0);
  });

  it("does not delete another user's subscription", async () => {
    await subscribeAs(USER_ID);

    const response = await request(app)
      .post("/api/push/unsubscribe")
      .set("Authorization", `Bearer ${tokenFor(OTHER_USER_ID)}`)
      .send({ endpoint: ENDPOINT });

    expect(response.status).toBe(200);
    expect(await Subscription.countDocuments()).toBe(1);
  });
});
