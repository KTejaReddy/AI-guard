/**
 * Small, curated, human-maintained vocabulary.
 *
 * AI Guard never infers meaning statistically: it compares stored values against
 * known values of a subject (or literal numbers/quoted strings) inside sentences
 * where the AI makes an assertion. This vocabulary only widens recall; every hit
 * is still resolved deterministically.
 */

export interface EntityDomain {
  id: string;
  /** Subject terms that select this domain from a stored fact's key/label/aliases. */
  subjectTerms: string[];
  /** Mutually exclusive-ish values that belong to the domain. */
  values: string[];
}

export const ENTITY_DOMAINS: EntityDomain[] = [
  {
    id: "database",
    subjectTerms: [
      "database", "db", "datastore", "data store", "databases", "persistence", "storage engine", "rdbms",
    ],
    values: [
      "MySQL", "PostgreSQL", "Postgres", "MariaDB", "MongoDB", "Mongo", "SQLite", "Microsoft SQL Server",
      "SQL Server", "Oracle", "Redis", "Cassandra", "DynamoDB", "Firestore", "Firebase", "Snowflake",
      "Supabase", "Neo4j", "Elasticsearch", "CockroachDB", "ClickHouse", "DuckDB", "Oracle Database",
    ],
  },
  {
    id: "frontend",
    subjectTerms: ["frontend", "front-end", "ui framework", "client", "ui library", "web framework"],
    values: [
      "React", "Vue", "Angular", "Svelte", "SolidJS", "Next.js", "Nuxt", "Remix", "Astro", "Qwik",
      "Ember", "jQuery", "SvelteKit", "Preact",
    ],
  },
  {
    id: "backend",
    subjectTerms: ["backend", "back-end", "server", "server framework", "api framework", "api server"],
    values: [
      "FastAPI", "Django", "Flask", "Express", "NestJS", "Spring Boot", "Spring", "Ruby on Rails",
      "Rails", "Laravel", "ASP.NET", "ASP.NET Core", ".NET", "Gin", "Fiber", "Actix", "Ktor", "Phoenix",
      "Hapi", "Koa", "Starlette",
    ],
  },
  {
    id: "language",
    subjectTerms: ["language", "programming language", "lang", "code language"],
    values: [
      "Python", "JavaScript", "TypeScript", "Java", "C#", "C++", "C", "Go", "Golang", "Rust", "PHP",
      "Ruby", "Kotlin", "Swift", "Scala", "Dart", "Elixir", "Perl", "R", "Lua", "Julia", "Zig",
    ],
  },
  {
    id: "platform",
    subjectTerms: ["platform", "operating system", "os", "target platform", "device"],
    values: [
      "Windows", "macOS", "Mac", "Linux", "Ubuntu", "Debian", "Fedora", "Arch Linux", "Android", "iOS",
      "ChromeOS", "FreeBSD", "WSL",
    ],
  },
  {
    id: "cloud",
    subjectTerms: ["cloud", "hosting", "host", "deployment target", "infrastructure", "provider"],
    values: [
      "AWS", "Azure", "Google Cloud", "GCP", "Vercel", "Netlify", "Heroku", "DigitalOcean", "Cloudflare",
      "Railway", "Render", "Fly.io", "Oracle Cloud", "IBM Cloud", "Hetzner", "Linode",
    ],
  },
  {
    id: "packageManager",
    subjectTerms: ["package manager", "dependency manager", "installer"],
    values: ["npm", "pnpm", "yarn", "bun", "pip", "pipenv", "poetry", "conda", "uv", "cargo", "go modules", "composer", "nuget", "maven", "gradle"],
  },
  {
    id: "styling",
    subjectTerms: ["styling", "css", "css framework", "design system", "ui toolkit"],
    values: ["Tailwind CSS", "Tailwind", "Bootstrap", "Sass", "SCSS", "Less", "styled-components", "CSS Modules", "Emotion", "Chakra UI", "Material UI", "MUI", "Bulma", "Vanilla CSS"],
  },
  {
    id: "testing",
    subjectTerms: ["testing", "test framework", "test runner", "tests"],
    values: ["Jest", "Vitest", "Mocha", "Jasmine", "Playwright", "Cypress", "Puppeteer", "pytest", "unittest", "JUnit", "TestNG", "RSpec", "Go testing", "Selenium", "WebdriverIO"],
  },
  {
    id: "ci",
    subjectTerms: ["ci", "ci/cd", "pipeline", "continuous integration", "build system"],
    values: ["GitHub Actions", "GitLab CI", "CircleCI", "Jenkins", "Travis CI", "Azure Pipelines", "Bitbucket Pipelines", "Buildkite", "TeamCity", "Drone CI"],
  },
  {
    id: "auth",
    subjectTerms: ["auth", "authentication", "authorization", "login", "identity"],
    values: ["OAuth", "OAuth2", "OIDC", "JWT", "Session cookies", "Firebase Auth", "Auth0", "Clerk", "Supabase Auth", "NextAuth", "Keycloak", "SAML", "LDAP", "Basic auth", "API keys"],
  },
  {
    id: "license",
    subjectTerms: ["license", "licence", "licensing"],
    values: ["MIT", "Apache 2.0", "GPL", "GPLv3", "AGPL", "BSD", "BSD-3-Clause", "MPL 2.0", "LGPL", "Unlicense", "proprietary", "commercial license", "Creative Commons"],
  },
  {
    id: "cost",
    subjectTerms: ["cost", "pricing", "price", "budget", "plan", "billing"],
    values: ["free", "free tier", "paid", "subscription", "freemium", "open source", "enterprise plan", "usage-based", "one-time payment"],
  },
  {
    id: "versionControl",
    subjectTerms: ["version control", "vcs", "scm"],
    values: ["Git", "GitHub", "GitLab", "Bitbucket", "Mercurial", "Subversion", "SVN", "Perforce", "Azure DevOps"],
  },
  {
    id: "orm",
    subjectTerms: ["orm", "data access", "query builder"],
    values: ["Prisma", "TypeORM", "Sequelize", "SQLAlchemy", "Django ORM", "Hibernate", "Entity Framework", "Drizzle", "Mongoose", "Knex", "GORM", "Eloquent"],
  },
  {
    id: "runtime",
    subjectTerms: ["runtime", "engine", "environment"],
    values: ["Node.js", "Node", "Deno", "Bun", "JVM", "CPython", "PyPy", "V8", "V8 engine", "SpiderMonkey", ".NET runtime", "Java 21", "HotSpot"],
  },
];

/** All values from every domain, sorted longest-first so multiword wins. */
export const ALL_VALUES: string[] = (() => {
  const set = new Set<string>();
  for (const d of ENTITY_DOMAINS) for (const v of d.values) set.add(v);
  return Array.from(set).sort((a, b) => b.length - a.length);
})();

/** Find the domain whose subject terms match the given fact subject text. */
export function domainForSubject(subjectText: string): EntityDomain | null {
  const text = subjectText.toLowerCase();
  let best: { domain: EntityDomain; length: number } | null = null;
  for (const domain of ENTITY_DOMAINS) {
    for (const term of domain.subjectTerms) {
      if (text === term) return domain;
      if (text.includes(term)) {
        if (!best || term.length > best.length) best = { domain, length: term.length };
      }
    }
  }
  return best ? best.domain : null;
}

export function valuesForSubject(subjectText: string): string[] {
  const domain = domainForSubject(subjectText);
  return domain ? domain.values : [];
}
