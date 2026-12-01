from django.db import models
from sqlalchemy.orm import DeclarativeBase


class Product(models.Model):
    name = models.CharField(max_length=100)


class Base(DeclarativeBase):
    pass


class Payment(Base):
    __tablename__ = "payments"
