# Attendly — Smart Student Attendance

Attendly is a portfolio prototype for managing class attendance with separate teacher and student accounts. It combines expiring classroom QR codes with location and camera checks, then records attendance for teacher and student dashboards.

## Features

- Separate teacher and student login flows and SQLite databases.
- Rotating attendance codes with configurable expiration.
- Student check-in flow with browser location and camera permission checks.
- Teacher class sessions and present/absent reports by date, roll number, or name.
- Student overview with period history, daily attendance, and recent activity.
- CSV import for local student account setup.

## Run locally

Install Node.js 24 or newer, then run `start-attendly.bat` or `node server.js`. On first run, create a teacher account. The app creates its SQLite files in `data/`; keep that folder for local attendance history. The first setup creates a sample student: roll `1001`, password `student123`.

## Public portfolio demo

The `render.yaml` Blueprint is configured for a free Render web service. Push this project to GitHub, then create a new Render Blueprint from the repository. Render serves the Node app at a public URL and starts it with the host and port expected by its web service runtime.

The hosted demo uses fictional sample accounts:

| Role | Login | Password |
| --- | --- | --- |
| Teacher | `demo.teacher@attendly.local` | `AttendlyDemo2026!` |
| Student | `1001` | `student123` |

The demo disables class and account administration while allowing visitors to try teacher sessions and student check-in. Its storage is temporary, so demo records can reset when the service restarts or redeploys. Free Render web services can spin down after inactivity. Do not use this public demo with real student names, credentials, attendance, or location data.

## Prototype limitations

- The camera step checks camera access and capture only; it does not identify or match a face.
- Location permission is checked in the browser. A campus geofence is enforced only when `CAMPUS_LAT` and `CAMPUS_LNG` are configured.
- This project is a portfolio prototype, not a production attendance service.

## Local environment variables

- `PORT` — server port (default `4173`; uses an available port locally if occupied).
- `HOST` — bind address (defaults to loopback locally; set `0.0.0.0` on a web host).
- `DATA_DIR` — SQLite storage folder (defaults to `data/`).
- `DEMO_MODE=true` — seed the fictional public demo accounts and disable account/class administration.
- `CAMPUS_LAT`, `CAMPUS_LNG`, `CAMPUS_RADIUS_METERS` — optional geofence coordinates and radius (default `150` metres).
