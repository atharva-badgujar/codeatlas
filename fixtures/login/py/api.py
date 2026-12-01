import hashlib

import jwt
from fastapi import APIRouter, Depends

router = APIRouter(prefix="/api/py")


def get_current_user():
    return {"id": "1"}


@router.get("/me")
def me(user=Depends(get_current_user)):
    return {"user": user}


@router.post("/orders")
def create_order(user=Depends(get_current_user)):
    return {"ok": True}


# Planted: the other routes that change data check the caller; this one does not.
@router.delete("/users/{user_id}")
def delete_user(user_id: str):
    return {"deleted": user_id}


# Planted: MD5 is not a password hash.
def hash_password(password):
    return hashlib.md5(password.encode()).hexdigest()


# Planted: the signature is switched off, and the key is written into the code.
def read_token(token):
    return jwt.decode(token, "s3cret", options={"verify_signature": False})
