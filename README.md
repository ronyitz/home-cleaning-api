# Home Cleaning API

REST API for a household cleaning app. Members of a household share rooms and recurring cleaning tasks, mark tasks as done, and get push notifications: when someone else completes a task, and as a scheduled digest of upcoming tasks. Every completion is saved to a history of who did what and when, and household activity (tasks and rooms added, completed or deleted) is streamed through Kafka into an activity feed. Members can also report a task in free text (for example, in Hebrew, "I cleaned the toilet in Agam's bathroom"), and an LLM finds the matching task.

## Live demo

- **App:** [home-cleaning-ui.vercel.app](https://home-cleaning-ui.vercel.app/)

> The API runs on Render's free tier, which sleeps when idle. The first request after a quiet period can take up to a minute while the server wakes up.

<p>
  <img src="docs/screenshot.jpeg" alt="App login screen" width="250">
  <img src="docs/screenshot2.jpeg" alt="Rooms with task progress" width="250">
</p>


## Tech stack

- **Runtime:** Node.js 22, Express 5
- **Database:** MongoDB with Mongoose, using transactions for multi-document writes
- **Cache / rate limiting:** Redis
- **Background jobs:** BullMQ on Redis (retries with exponential backoff, scheduled jobs)
- **Event streaming:** Apache Kafka with kafkajs (a single KRaft node in Docker Compose locally, with support for managed Kafka on Aiven)
- **Auth:** JWT, role-based authorization, household-level data isolation
- **Notifications:** Web Push (VAPID)
- **AI:** Claude API (Claude Haiku 5.5) with structured outputs, schema defined with Zod
- **Logging:** pino structured JSON logs, one line per request (pino-http) with a request id
- **Docs:** Swagger / OpenAPI, Postman collection
- **Testing:** Jest, Supertest, mongodb-memory-server (in-memory replica set)
- **CI/CD:** GitHub Actions, deployed to Render after tests pass
- **Local environment:** Docker, Docker Compose

## Run locally with Docker (recommended)

Requires only [Docker Desktop](https://www.docker.com/products/docker-desktop/).

```bash
git clone https://github.com/ronyitz/home-cleaning-api.git
cd home-cleaning-api
docker compose up -d
```

This starts the API, MongoDB, Redis and Kafka. No `.env` file is needed. The API in this setup runs without the activity feed (`KAFKA_ENABLED` is off); see [How the activity feed works](#how-the-activity-feed-works) to turn it on.

- API: http://localhost:3001
- Health check: http://localhost:3001/api/health
- Swagger docs: http://localhost:3001/api-docs

Useful commands:

```bash
docker compose up --watch      # live reload: code changes in src/ restart the API
docker compose logs -f api     # follow API logs (JSON)
docker compose logs -f --no-log-prefix api | npx pino-pretty -c   # same, human-readable
docker compose down            # stop (data is kept in a volume)
docker compose down -v         # stop and wipe the local database
```

To enable push notifications locally, create a `.env` file with VAPID keys (see `.env.example`). To use the AI command endpoint, add an `ANTHROPIC_API_KEY` to the same file.

## Run locally without Docker

Requires Node.js 22, plus a MongoDB and a Redis instance (local or hosted). MongoDB must run as a replica set, because signup uses transactions. MongoDB Atlas already does; a local standalone server does not.

```bash
npm install
cp .env.example .env    # then fill in the values
npm run dev
```

The API runs on http://localhost:3000. Kafka is optional: without it, everything works except the activity feed.

## Tests

```bash
npm test
```

Tests run automatically on every push and pull request via GitHub Actions.

## API overview

All routes are under `/api`. Full documentation is available in Swagger at `/api-docs`.

| Area | Routes |
|---|---|
| Auth | `POST /auth/signup`, `POST /auth/login`, `GET /auth/verify` |
| Rooms | list, create, update, delete, reorder (create/update/delete are admin only) |
| Tasks | list by household or room, create, update, complete, delete |
| History | `GET /history/:household`: completions newest first, optional `?taskId=` and `?days=` filters |
| Feed | `GET /feed/:household`: household activity newest first, optional `?limit=` (up to 50), `?since=` (a period) and `?before=` ("show more") |
| Push | `GET /push/vapid-public-key`, `POST /push/subscribe`, `POST /push/unsubscribe` |
| AI | `POST /ai/command`: finds the household tasks a free-text sentence says were completed |

All routes except auth require a `Bearer` token. Users only see data from their own household.

Errors always have the same shape: `{ "success": false, "error": { "status": 404, "message": "Room not found" } }`. Every response includes an `X-Request-Id` header. Include it when reporting a problem, so the exact request can be found in the logs.

## Try the API with Postman

The repo includes a Postman collection with a request for every route, stored as files in [`postman/`](postman/).

1. Start the API with Docker (`docker compose up -d`).
2. In Postman, open this project folder and select the **Docker** environment (`http://localhost:3001/api`).
3. Send **Auth → signup** to create a test user (it generates a random email). Note the email and password it used (the request body, or the Postman Console).
4. Add them to your Postman **Local Vault** as `email` and `password`. Credentials live only in the vault, never in the collection files.
5. Send **Auth → login**. Its script saves the token and household id to the environment, and every other request uses them automatically. Creating a room or a task saves its id, so update, complete and delete requests work on it.

The **Production** environment is included without its URL on purpose. **AI → command** calls a paid model and is limited to 3 requests per hour per user.

## How notifications work

Push notifications are sent through a BullMQ job queue, not inside the HTTP request:

1. Completing a task saves the task and its history record in one transaction, then adds a `task-completed` job.
2. The worker finds the household's push subscriptions and adds one `send-push` job per subscription.
3. Each `send-push` job is retried with backoff on temporary failures. Expired subscriptions (404/410) are deleted, and other permanent errors are not retried.

A job scheduler adds a `daily-digest` job on a cron schedule (Israel time), which sends each household a summary of its upcoming tasks the same way.

The worker runs in the same process as the API, to fit Render's free tier.

## How the activity feed works

The feed shows what happened in the household ("Dana completed Floor mopping in the living room"). It is built from events on a Kafka topic, not written by the request itself:

1. After a change is saved, the service publishes a fact to the `household-events` topic: `task.completed`, `task.created`, `task.deleted`, `room.created` or `room.deleted`. Each event has a unique `eventId`, who did it (`actor`) and when (`occurredAt`). Deleting a room publishes one `room.deleted` with how many tasks went with it, not one event per task.
2. The household id is the message key, so all events of one household land in the same partition, in order.
3. A consumer in the group `feed` reads the topic and writes one `FeedItem` per event to MongoDB. Kafka keeps the group's offset, so after a restart the consumer continues where it stopped.
4. `GET /feed/:household` reads the feed items. Kafka is not involved in reading.

Reliability:

- **Read twice, written once:** a message can be delivered again after a crash (at-least-once). A unique index on `eventId` turns the second write into a no-op.
- **Bad messages don't block the partition:** a message that isn't valid JSON, or that doesn't fit the model, is logged and skipped. A temporary error (for example, MongoDB unavailable) is thrown, so the same message is retried.
- **Kafka is optional:** the server starts and listens first, then connects to Kafka in the background, and retries every minute if Kafka is unreachable. Until then, the API works without the feed.
- **Known gap:** the change is saved to MongoDB first and the event is published after, as two separate writes. If Kafka is unreachable at that moment, that event is lost and the feed misses an item. The planned fix is the transactional Outbox pattern.

Kafka is off unless `KAFKA_ENABLED=true`. To run the feed locally, start Kafka with `docker compose up -d kafka`, set `KAFKA_ENABLED=true` and `KAFKA_BROKERS=localhost:9092` in `.env`, and run the API with `npm run dev`. To use managed Kafka instead, the same code connects to Aiven over SSL with a SASL login and Aiven's CA certificate (`KAFKA_SASL_USERNAME`, `KAFKA_SASL_PASSWORD`, `KAFKA_CA_CERT`; see `.env.example`).

## How the AI command works

`POST /ai/command` turns a free-text sentence into matching tasks. It only searches and never changes data:

1. The server loads the household's tasks (from the user's token, never from the request) and sends them to Claude with the user's text. The text is capped at 500 characters and wrapped in tags, so the model treats it as data, not as instructions.
2. Claude answers with structured output: JSON that must match a schema of task ids.
3. The answer is treated as untrusted input. The server keeps only ids of the household's own tasks, which drops made-up ids and ids of other households.
4. The client shows the matches for the user to confirm. Completing a task still goes through `PATCH /tasks/:taskId/complete`, with its usual authorization, transaction and notifications.

## Logging and errors

Logs are structured JSON (pino), so a log service can search and filter them by field and level:

1. Every request writes one line with its method, URL, status, response time, request id and user id. Health-check pings are skipped.
2. Every error raised during a request goes through one error handler. Expected rejections (4xx: validation, permissions, unknown route) are logged as `warn` with the reason. Unexpected errors are logged as `error` with the stack trace, and the client gets a generic 500.
3. Values the user sent are never logged. A duplicate email or an invalid field is logged by field name only.
4. When the AI provider fails, the client gets a 502, so a problem with the provider (for example, its API key) never looks like the user's own login has expired.
5. Crashes outside a request (an uncaught exception or an unhandled promise rejection) are logged as `fatal` before the process exits, and Render restarts it.

## Project structure

```
src/
  config/        Redis client, Kafka client, logger
  constants/     Shared constants (room types)
  consumers/     Kafka consumers (the activity feed)
  controllers/   Request handlers (thin: read the request, call a service)
  events/        Kafka producer and the household event types
  middleware/    Auth, validation, rate limiting, error handling
  models/        Mongoose schemas
  queues/        BullMQ notification queue and job schedulers
  routes/        Express routers
  services/      Business logic (auth, rooms, tasks, history, feed, push subscriptions, AI)
  utils/         ApiError, invite code generator
  workers/       BullMQ worker that processes notification jobs
  app.js         Express app setup
  server.js      Entry point (connects to MongoDB and Redis, starts the worker and the server, then Kafka)
tests/           Jest + Supertest tests
postman/         Postman collection (one file per request) and environments
scripts/         One-off maintenance scripts
```
