from pydantic import BaseModel


class LoginRequest(BaseModel):
    username: str
    password: str


class TokenResponse(BaseModel):
    success: bool
    token: str
    username: str
    display_name: str
    role: str


class UserClaims(BaseModel):
    sub: str
    display_name: str
    jellyfin_id: str
    role: str
    iat: int
    exp: int
    jti: str
