# Core API

Production-ready Express.js REST API with TypeScript, built following best practices and modern patterns.

## Features

- **TypeScript** - Full type safety with CommonJS compilation
- **Express 5** - Latest Express version
- **Path Aliases** - Clean imports using `@/` alias for `src/`
- **API Versioning** - Built-in versioning support (v1, v2, etc.)
- **Error Handling** - Centralized error handling with custom error classes
- **Validation** - Zod schema validation for requests
- **Security** - Helmet, CORS, and rate limiting
- **Logging** - Custom logger with request tracking
- **Graceful Shutdown** - Proper cleanup on process termination
- **Prisma** - Database ORM with auto-generated Zod schemas
- **Type Safety** - End-to-end type safety from database to validation
- **Code Quality** - ESLint, Prettier, Husky pre-commit hooks

## Project Structure

```
core-api/
├── src/
│   ├── config/           # Configuration files
│   │   └── env.ts        # Environment variables validation
│   ├── controllers/      # Route controllers
│   │   ├── health.controller.ts
│   │   └── user.controller.ts
│   ├── middleware/       # Custom middleware
│   │   ├── errorHandler.ts
│   │   ├── requestLogger.ts
│   │   └── validate.ts
│   ├── routes/           # Route definitions
│   │   ├── index.ts
│   │   └── v1/
│   │       ├── index.ts
│   │       ├── health.routes.ts
│   │       └── user.routes.ts
│   ├── services/         # Business logic
│   │   └── user.service.ts
│   ├── types/            # TypeScript type definitions
│   │   └── index.ts
│   ├── utils/            # Utility functions
│   │   ├── asyncHandler.ts
│   │   ├── errors.ts
│   │   ├── logger.ts
│   │   └── response.ts
│   ├── app.ts            # Express app setup
│   └── index.ts          # Server entry point
├── prisma/               # Prisma schema and migrations
├── .env.example          # Environment variables template
├── package.json
└── tsconfig.json
```

## Getting Started

### Prerequisites

- Node.js >= 18
- Yarn or npm
- PostgreSQL (or your preferred database)

### Installation

1. Clone the repository
2. Install dependencies:

```bash
yarn install
```

3. Set up environment variables:

```bash
cp .env.example .env
```

4. Update `.env` with your configuration:

```env
NODE_ENV=development
PORT=3000
DATABASE_URL="postgresql://user:password@localhost:5432/wavv_db"
CORS_ORIGIN=http://localhost:3000
```

5. Run Prisma migrations and generate types:

```bash
yarn prisma:migrate
yarn prisma:generate
```

This will:

- Create your database tables
- Generate the Prisma Client
- Auto-generate Zod validation schemas from your Prisma models

6. Start the development server:

```bash
yarn dev
```

## API Endpoints

### Health Check

- `GET /api/v1/health` - Health check endpoint
- `GET /api/v1/ready` - Readiness check endpoint

### Users (Example)

- `GET /api/v1/users` - Get all users (paginated)
- `GET /api/v1/users/:id` - Get user by ID
- `POST /api/v1/users` - Create new user
- `PATCH /api/v1/users/:id` - Update user
- `DELETE /api/v1/users/:id` - Delete user

## Response Format

All API responses follow a consistent format:

### Success Response

```json
{
  "success": true,
  "data": { ... },
  "meta": {
    "timestamp": "2024-01-20T10:00:00.000Z",
    "path": "/api/v1/users",
    "method": "GET"
  }
}
```

### Error Response

```json
{
  "success": false,
  "error": {
    "message": "Validation failed",
    "code": "VALIDATION_ERROR",
    "details": [...]
  },
  "meta": {
    "timestamp": "2024-01-20T10:00:00.000Z",
    "path": "/api/v1/users",
    "method": "POST"
  }
}
```

### Paginated Response

```json
{
  "success": true,
  "data": [...],
  "pagination": {
    "page": 1,
    "limit": 10,
    "total": 100,
    "totalPages": 10
  },
  "meta": { ... }
}
```

## Error Handling

Custom error classes are available:

```typescript
import {
    NotFoundError,
    ValidationError,
    UnauthorizedError,
} from '@/utils/errors';

// In your service or controller
throw new NotFoundError('User not found');
throw new ValidationError('Invalid email', { field: 'email' });
throw new UnauthorizedError('Invalid credentials');
```

## Validation with Auto-Generated Zod Schemas

The project uses `prisma-zod-generator` to automatically generate Zod schemas from your Prisma models, eliminating type duplication:

```typescript
// After running `yarn prisma:generate`, import auto-generated schemas
import { UserCreateInputSchema } from '@/generated/zod';
import { validate } from '@/middleware/validate';
import { z } from 'zod';

const createUserSchema = z.object({
    body: UserCreateInputSchema,
});

router.post('/users', validate(createUserSchema), controller.create);
```

**Benefits:**

- ✅ Single source of truth (Prisma schema)
- ✅ No manual type/validation duplication
- ✅ Automatic updates when models change
- ✅ Full type safety from DB to validation

### Prisma Schema Example

```prisma
model User {
  id        String   @id @default(cuid())
  email     String   @unique
  name      String
  password  String
  role      String   @default("user")
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt
}
```

Run `yarn prisma:generate` and Zod schemas are automatically created!

## Adding New Routes

1. Create a controller in `src/controllers/`
2. Create a service in `src/services/`
3. Create routes in `src/routes/v1/`
4. Register routes in `src/routes/v1/index.ts`

Example:

```typescript
// 1. Add model to prisma/schema.prisma
model Product {
  id          String   @id @default(cuid())
  name        String
  description String
  price       Float
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
}

// 2. Run: yarn prisma:generate && yarn prisma:migrate

// 3. src/services/product.service.ts
import { prisma } from '@/lib/prisma';
import type { Prisma } from '@prisma/client';

export class ProductService {
  async getAll() {
    return prisma.product.findMany();
  }

  async create(data: Prisma.ProductCreateInput) {
    return prisma.product.create({ data });
  }
}

// 4. src/controllers/product.controller.ts
import { Request, Response } from 'express';
import { ResponseUtil } from '@/utils/response';
import { ProductService } from '@/services/product.service';

export class ProductController {
  private service = new ProductService();

  async getAll(req: Request, res: Response): Promise<void> {
    const products = await this.service.getAll();
    ResponseUtil.success(res, products);
  }

  async create(req: Request, res: Response): Promise<void> {
    const product = await this.service.create(req.body);
    ResponseUtil.created(res, product);
  }
}

// 5. src/routes/v1/product.routes.ts
import { Router } from 'express';
import { ProductController } from '@/controllers/product.controller';
import { asyncHandler } from '@/utils/asyncHandler';
import { validate } from '@/middleware/validate';
import { ProductCreateInputSchema } from '@/generated/zod'; // Auto-generated!
import { z } from 'zod';

const router = Router();
const controller = new ProductController();

const createSchema = z.object({ body: ProductCreateInputSchema });

router.get('/', asyncHandler(controller.getAll.bind(controller)));
router.post('/', validate(createSchema), asyncHandler(controller.create.bind(controller)));

export default router;

// 6. src/routes/v1/index.ts
import productRoutes from './product.routes';

router.use('/products', productRoutes);
```

## Scripts

- `yarn dev` - Start development server with hot reload
- `yarn build` - Build for production
- `yarn start` - Start production server
- `yarn lint` - Lint code
- `yarn format` - Format code with Prettier
- `yarn prisma:generate` - Generate Prisma client
- `yarn prisma:migrate` - Run database migrations

## Environment Variables

| Variable                | Description                               | Default     |
| ----------------------- | ----------------------------------------- | ----------- |
| NODE_ENV                | Environment (development/production/test) | development |
| PORT                    | Server port                               | 3000        |
| DATABASE_URL            | Database connection string                | -           |
| CORS_ORIGIN             | Allowed CORS origins                      | \*          |
| RATE_LIMIT_WINDOW_MS    | Rate limit window in ms                   | 900000      |
| RATE_LIMIT_MAX_REQUESTS | Max requests per window                   | 100         |
| LOG_LEVEL               | Logging level                             | info        |

## Security Features

- **Helmet** - Sets security headers
- **CORS** - Configurable cross-origin resource sharing
- **Rate Limiting** - Prevents abuse
- **Input Validation** - Zod schema validation
- **Error Handling** - Prevents information leakage

## Path Aliases

The project uses `@/` as an alias for the `src/` directory. This allows for cleaner imports:

```typescript
// Instead of:
import { UserService } from '../../services/user.service';

// Use:
import { UserService } from '@/services/user.service';
```

Path aliases are configured in `tsconfig.json` and work seamlessly in both development and production.

## Best Practices

1. **Path Aliases** - Use `@/` for all imports from the `src/` directory
2. **Regular Methods** - Use regular class methods, not arrow functions (arrow functions only for pure anonymous functions)
3. **Async Error Handling** - Wrap async route handlers with `asyncHandler` in route definitions
4. **Method Binding** - Use `.bind(controller)` when passing instance methods to routes
5. **Prisma Types** - Use `Prisma.ModelCreateInput` and `Prisma.ModelUpdateInput` types in services
6. **Auto-Generated Schemas** - Use generated Zod schemas from Prisma models to avoid duplication
7. **Type Safety** - Leverage end-to-end type safety from Prisma to validation to response
8. **Validation** - Always validate user input with Zod schemas
9. **Logging** - Use the logger utility instead of console.log
10. **Error Classes** - Use custom error classes for better error handling
11. **Services** - Keep business logic and Prisma queries in services, not controllers
12. **Response Utility** - Use ResponseUtil for consistent responses
13. **Exclude Sensitive Data** - Use Prisma's `select` to exclude sensitive fields like passwords from responses

## License

MIT
