from fastapi import APIRouter, FastAPI

from . import jobs
from .services import compute_total

app = FastAPI()
router = APIRouter(prefix="/api/py")


@router.get("/health")
def health():
    return {"ok": True}


@router.post("/jobs/{job_id}")
def run_job(job_id: str):
    return jobs.start(job_id, compute_total([1, 2]))


app.include_router(router)
