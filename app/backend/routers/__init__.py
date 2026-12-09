from backend.routers import admin, chat, digests, ops, platform

ROUTERS = [platform.router, digests.router, chat.router, ops.router, admin.router]
