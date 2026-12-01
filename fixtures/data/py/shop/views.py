from sqlalchemy import select, delete
from .models import Product, Payment


def list_products():
    return Product.objects.filter(active=True)


def drop_old_products():
    Product.objects.filter(old=True).delete()


def payments(session):
    return session.execute(select(Payment)).all()


def refund(session, pid):
    session.execute(delete(Payment).where(Payment.id == pid))


def raw_totals(cursor):
    cursor.execute("SELECT sum(amount) FROM ledger WHERE day = %s", ["today"])


def log_event(db, event):
    db.events.insert_one(event)
