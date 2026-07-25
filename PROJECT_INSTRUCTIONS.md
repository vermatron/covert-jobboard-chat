# Project Instructions

## Overview
This document outlines the technical requirements and features for a full-stack application with:
- **Backend (secret-keeper-api)**: Kotlin + Dropwizard + GraphQL API
- **Frontend (secret-keeper-ui)**: React application consuming GraphQL API
- **Communication**: Frontend uses GraphQL to communicate with backend

---

## Application Architecture

### High-Level Structure
```
┌──────────────────────────┐
│   secret-keeper-ui       │
│   React Frontend         │
│   (GraphQL Client)       │
└───────────┬──────────────┘
            │ GraphQL
            │ HTTP(S)
┌───────────▼──────────────┐
│   secret-keeper-api      │
│   Kotlin + Dropwizard    │
│   + GraphQL API          │
└───────────┬──────────────┘
            │
┌───────────▼──────────────┐
│   AWS DynamoDB           │
└──────────────────────────┘
```

---

## Backend Tech Stack

### Core Technologies
- **Language**: Kotlin
- **API**: GraphQL
- **Framework**: Dropwizard
- **Build Tool**: Gradle (or Maven - TBD)
- **Database**: AWS DynamoDB
- **GraphQL Library**: graphql-java with Dropwizard integration

### Backend Architecture
- **Architecture**: Hexagonal Architecture (Ports & Adapters)
  - Core domain logic independent of external dependencies
  - Ports (interfaces) for external interactions
  - Adapters for specific implementations
- **Module Structure**:
  - `core`: Domain models, business logic, port interfaces (repository interfaces)
  - `api`: GraphQL schema, resolvers, API layer
  - `http`: HTTP transport, Dropwizard resources
  - `db`: DynamoDB repository implementations, adapters
  - `app`: Application configuration, main class, dependency injection

---

## Frontend Tech Stack

### Core Technologies
- **Language**: TypeScript / JavaScript
- **Framework**: React
- **GraphQL Client**: Apollo Client (or urql/Relay - TBD)
- **Build Tool**: Vite (or Create React App - TBD)
- **State Management**: TBD (Context API / Redux / Zustand)
- **UI Library**: TBD (Material-UI / Ant Design / Tailwind CSS)

### Frontend Architecture
- **Component Structure**: TBD (Atomic Design / Feature-based)
- **Routing**: React Router
- **Testing**: Jest, React Testing Library
- **Type Safety**: TypeScript with GraphQL Code Generator (for type-safe queries)

---

## Deployment & Infrastructure

### Deployment Options
- **Option 1**: Raspberry Pi
  - **secret-keeper-ui**: Static files served via Nginx
  - **secret-keeper-api**: JAR running as systemd service
  - Expose to internet via port forwarding/tunnel (Cloudflare Tunnel/ngrok)
- **Option 2**: AWS
  - **secret-keeper-ui**: S3 + CloudFront (or Vercel/Netlify)
  - **secret-keeper-api**: ECS/EC2/Lambda (TBD)
  - DynamoDB: AWS managed service
- Decision to be made based on cost, scalability, and maintenance requirements

### Environments
- **Local**: Development environment on local machine
  - **secret-keeper-api**: Running on localhost:8080
  - **secret-keeper-ui**: Running on localhost:3000
  - DynamoDB: DynamoDB Local or localstack
- **Preprod**: Pre-production environment for testing before production release
- **Prod**: Production environment (either Raspberry Pi or AWS)

### Infrastructure
- **Containerization**: Docker (for consistency across environments)
  - Separate containers for secret-keeper-ui and secret-keeper-api
  - Docker Compose for local development
- **CI/CD**: GitHub Actions / GitLab CI (TBD)
  - Separate pipelines for each repository
  - Automated testing on PR
  - Automated deployment to preprod/prod

---

## Cross-Cutting Concerns

### Authentication & Authorization
- **Method**: TBD (JWT/OAuth2)
- **Backend**: Validate tokens, enforce authorization rules
- **Frontend**: Store tokens, attach to GraphQL requests

### Testing
- **Backend**: JUnit 5, Mockk, integration tests
- **Frontend**: Jest, React Testing Library, Cypress (E2E - TBD)

### Logging & Monitoring
- **Backend**: Logback (built-in with Dropwizard)
- **Frontend**: Console logging, error tracking (Sentry - TBD)
- **Monitoring**: TBD (Prometheus + Grafana / CloudWatch)

---

## Project Structure

### Repository Structure
This project consists of **two separate applications** that can live in separate Git repositories:

```
lets-keep-it-secret/              # Parent folder (not necessarily a git repo)
├── secret-keeper-api/            # Backend: Kotlin + Dropwizard + GraphQL (separate git repo)
│   ├── .git/                    # Backend repository
│   ├── app/                     # Application module
│   ├── core/                    # Domain models, business logic, port interfaces
│   ├── api/                     # GraphQL schemas and resolvers
│   ├── http/                    # HTTP resources
│   ├── db/                      # DynamoDB adapters
│   ├── build.gradle.kts
│   ├── settings.gradle.kts
│   ├── Dockerfile
│   └── README.md
│
├── secret-keeper-ui/             # Frontend: React application (separate git repo)
│   ├── .git/                    # Frontend repository
│   ├── src/
│   │   ├── components/          # React components
│   │   ├── graphql/             # GraphQL queries/mutations
│   │   ├── pages/               # Page components
│   │   ├── hooks/               # Custom React hooks
│   │   └── utils/               # Utility functions
│   ├── package.json
│   ├── vite.config.ts (or similar)
│   ├── Dockerfile
│   └── README.md
│
├── docker-compose.yml            # Local development setup (optional, for running both together)
└── PROJECT_INSTRUCTIONS.md       # This file (shared documentation)
```

### Repository Strategy
- **Option 1**: Multi-repo (Poly-repo) - RECOMMENDED
  - `secret-keeper-api/` has its own Git repository
  - `secret-keeper-ui/` has its own Git repository
  - Independent version control, CI/CD, and deployment
  - Teams can work independently
  - Clear separation of concerns

- **Option 2**: Monorepo
  - Single Git repository at the root level
  - Both `secret-keeper-api/` and `secret-keeper-ui/` under same repository
  - Shared tooling, easier to coordinate changes
  - Single CI/CD pipeline

---

## Features

### Feature 1: [Feature Name]
**Description**:

**Requirements**:
-
-

**Acceptance Criteria**:
-
-

---

### Feature 2: [Feature Name]
**Description**:

**Requirements**:
-
-

**Acceptance Criteria**:
-
-

---

### Feature 3: [Feature Name]
**Description**:

**Requirements**:
-
-

**Acceptance Criteria**:
-
-

---

## Non-Functional Requirements
- **Performance**:
- **Security**:
- **Scalability**:
- **Maintainability**:

---

## Development Phases
1. **Phase 1**:
2. **Phase 2**:
3. **Phase 3**:

---

## Notes
-
