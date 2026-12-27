FROM python:3.13-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY flow.py test_flow.py ./
RUN python test_flow.py
ENV PYTHONUNBUFFERED=1 DATA=/data
CMD ["python", "flow.py"]
