# Core API

Production-ready Express.js REST API with TypeScript, built following best practices and modern patterns.

## Features

- **TypeScript** - Full type safety with CommonJS compilation
- **Express 5** - Latest Express version
- **Path Aliases** - Clean imports using `@/` alias for `src/`
- **API Versioning** - Built-in versioning support (v1, v2, etc.)
- **Error Handling** - Centralized error handling with custom error classes
- **Security** - Helmet, CORS, and rate limiting
- **Logging** - Custom logger with request tracking
- **Graceful Shutdown** - Proper cleanup on process termination
- **Prisma** - Database ORM for type-safe database access
- **Code Quality** - ESLint, Prettier, Husky pre-commit hooks

## Project Structure

```
core-api/
├── src/
│   ├── config/           # Configuration files
│   │   └── env.ts        # Environment variables validation
│   ├── controllers/      # Route controllers
│   │   └── health.controller.ts
│   ├── middleware/       # Custom middleware
│   │   ├── errorHandler.ts
│   │   └── requestLogger.ts
│   ├── routes/           # Route definitions
│   │   ├── index.ts
│   │   └── v1/
│   │       ├── index.ts
│   │       └── health.routes.ts
│   ├── services/         # Business logic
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
- npm or yarn
- PostgreSQL (or your preferred database)

### Installation

1. Clone the repository
2. Install dependencies:

```bash
npm install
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
npm run prisma:migrate
npm run prisma:generate
```

This will:

- Create your database tables
- Generate the Prisma Client with TypeScript types

6. Start the development server:

```bash
npm run dev
```

## API Endpoints

### Health Check

- `GET /api/v1/health` - Health check endpoint
- `GET /api/v1/ready` - Readiness check endpoint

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

// 2. Run: npm run prisma:generate && npm run prisma:migrate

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

const router = Router();
const controller = new ProductController();

router.get('/', asyncHandler(controller.getAll.bind(controller)));
router.post('/', asyncHandler(controller.create.bind(controller)));

export default router;

// 6. src/routes/v1/index.ts
import productRoutes from './product.routes';

router.use('/products', productRoutes);
```

## Scripts

- `npm run dev` - Start development server with hot reload
- `npm run build` - Build for production
- `npm start` - Start production server
- `npm run lint` - Lint code
- `npm run format` - Format code with Prettier
- `npm run prisma:generate` - Generate Prisma client
- `npm run prisma:migrate` - Run database migrations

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
6. **Type Safety** - Leverage TypeScript and Prisma for end-to-end type safety
7. **Logging** - Use the logger utility instead of console.log
8. **Error Classes** - Use custom error classes for better error handling
9. **Services** - Keep business logic and Prisma queries in services, not controllers
10. **Response Utility** - Use ResponseUtil for consistent responses
11. **Exclude Sensitive Data** - Use Prisma's `select` to exclude sensitive fields like passwords from responses

## License

MIT
