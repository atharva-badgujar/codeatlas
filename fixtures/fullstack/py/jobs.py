from . import services


def start(job_id, total):
    return {"id": job_id, "total": total, "check": services.compute_total([total])}
