# Rolefinder

A small job board: browse open roles, filter and search them, read a role's
details and apply. It also has pages for companies, salary ranges and employers.

## Layout

```
secret-keeper-ui/   The site. React, Vite and Tailwind.
server/             Node service that serves the built site and its API.
```

## Run

```bash
cd secret-keeper-ui && npm install && npm run build   # builds the site into dist/
cd ../server        && npm install && npm start        # serves it on :8080
```

Open http://localhost:8080.

To work on the front end with hot reload, run `npm run dev` in
`secret-keeper-ui/`. The dev server does not run the API, so forms that post to
it will fail there. Check those against a build.

## Configuration

Both are environment variables read by the server.

| Variable   | Default       | What it does                        |
|------------|---------------|-------------------------------------|
| `PORT`     | `8080`        | Port the server listens on          |
| `DATA_DIR` | `server/data` | Where the server keeps its state    |

`server/data` is not committed.

## Pages

| Path          | What is there                                   |
|---------------|-------------------------------------------------|
| `/`           | Job list with search and filters                |
| `/jobs/:id`   | A role, with an application form                |
| `/companies`  | Companies and their open roles                  |
| `/salaries`   | Salary ranges by role                           |
| `/employers`  | Plans for hiring teams and a contact form       |
| `/help`, `/about` and others | Static information pages         |

The listings are sample data in `secret-keeper-ui/src/jobs.js`.

## Tests

```bash
cd server && npm test
```

The suite starts the real server against a temporary data directory. Build the
site first: some tests read the built files and skip when `dist/` is missing.
